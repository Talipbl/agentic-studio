import { execQuick, findBinary, spawnStream } from "./process.ts";
import type { CliRunEvent, CliRunInput, CliToolAdapter, CliToolStatus } from "./types.ts";

const LOGIN_HINT =
  "Terminalde 'agent login' komutunu çalıştırıp tarayıcıdan Cursor hesabınızla giriş yapın.";

// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /\u001b\[[0-9;]*[a-zA-Z]/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, "");
}

async function resolveCursorBinary(): Promise<string | null> {
  return (
    (await findBinary("agent", "MAR_CURSOR_AGENT_BIN")) ??
    (await findBinary("cursor-agent", "MAR_CURSOR_AGENT_BIN"))
  );
}

function parseModelList(stdout: string): string[] {
  const models: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of stripAnsi(stdout).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("Available") || line.startsWith("Tip:") || line.startsWith("─")) {
      continue;
    }
    const token = line.replace(/^[*•\-]\s*/, "").split(/\s+/)[0]?.trim();
    if (token && /^[a-zA-Z0-9][a-zA-Z0-9._:\-\[\]=,]+$/.test(token) && !seen.has(token)) {
      seen.add(token);
      models.push(token);
    }
  }
  return models;
}

function extractStreamJsonDelta(line: string): string | null {
  try {
    const ev = JSON.parse(line) as {
      type?: string;
      subtype?: string;
      text?: string;
      result?: string;
      message?: { content?: Array<{ type?: string; text?: string }> };
      delta?: { text?: string };
    };
    if (ev.type === "assistant" && Array.isArray(ev.message?.content)) {
      const joined = ev.message.content
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("");
      return joined || null;
    }
    if (typeof ev.delta?.text === "string") {
      return ev.delta.text;
    }
    if (typeof ev.text === "string" && ev.type !== "system") {
      return ev.text;
    }
    return null;
  } catch {
    return line;
  }
}

export const cursorAdapter: CliToolAdapter = {
  id: "cursor",
  name: "Cursor CLI",
  description:
    "Resmi Cursor CLI ('agent') — makinedeki Cursor hesabıyla çoklu model ve ajanlı kodlama çalıştırır.",
  binary: "agent",
  optional: false,
  loginHint: LOGIN_HINT,

  async listModels(): Promise<string[]> {
    const binaryPath = await resolveCursorBinary();
    if (!binaryPath) {
      return [];
    }
    const res = await execQuick(binaryPath, ["--list-models"], 10_000);
    if (res.exitCode !== 0 || !res.stdout) {
      return [];
    }
    return parseModelList(res.stdout);
  },

  async checkStatus(): Promise<CliToolStatus> {
    const binaryPath = await resolveCursorBinary();
    if (!binaryPath) {
      return {
        id: this.id,
        name: this.name,
        description: this.description,
        binary: this.binary,
        optional: this.optional,
        state: "missing",
        installed: false,
        authenticated: false,
        detail: "Cursor CLI ('agent') kurulu değil.",
        loginHint:
          "PowerShell'de: irm 'https://cursor.com/install?win32=true' | iex çalıştırıp 'agent login' yapın.",
        binaryPath: null,
        models: [],
      };
    }

    const res = await execQuick(binaryPath, ["status"], 8_000);
    const combined = stripAnsi(`${res.stdout}\n${res.stderr}`).trim();
    const lower = combined.toLowerCase();
    const unauth =
      res.exitCode !== 0 ||
      lower.includes("not logged in") ||
      lower.includes("unauthenticated") ||
      lower.includes("login required");

    if (unauth) {
      return {
        id: this.id,
        name: this.name,
        description: this.description,
        binary: this.binary,
        optional: this.optional,
        state: "auth_required",
        installed: true,
        authenticated: false,
        detail: combined || "Cursor CLI kurulu ancak oturum açılmamış.",
        loginHint: LOGIN_HINT,
        binaryPath,
        models: [],
      };
    }

    const models = await this.listModels?.() ?? [];
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      binary: this.binary,
      optional: this.optional,
      state: "ready",
      installed: true,
      authenticated: true,
      detail: combined || "Cursor oturumu aktif.",
      loginHint: LOGIN_HINT,
      binaryPath,
      models,
    };
  },

  async *run(input: CliRunInput): AsyncGenerator<CliRunEvent> {
    const status = await this.checkStatus();
    if (!status.installed || !status.binaryPath) {
      yield { type: "error", message: `Cursor CLI kurulu değil. ${status.loginHint}` };
      return;
    }
    if (!status.authenticated) {
      yield { type: "error", message: `Cursor CLI için giriş gerekli. ${LOGIN_HINT}` };
      return;
    }

    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--stream-partial-output",
      "--workspace",
      input.workspaceDir,
      "--trust",
    ];
    if (input.model?.trim()) {
      args.push("--model", input.model.trim());
    }
    if (input.mode === "plan" || input.mode === "ask") {
      args.push("--mode", input.mode);
    }

    let lineBuffer = "";
    let fullText = "";

    for await (const ev of spawnStream(status.binaryPath, args, {
      cwd: input.workspaceDir,
      stdinText: input.prompt,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    })) {
      if (ev.type === "delta") {
        lineBuffer += ev.text;
        let nl = lineBuffer.indexOf("\n");
        while (nl !== -1) {
          const line = lineBuffer.slice(0, nl).trim();
          lineBuffer = lineBuffer.slice(nl + 1);
          if (line) {
            const delta = extractStreamJsonDelta(line);
            if (delta) {
              fullText += delta;
              yield { type: "delta", text: delta };
            }
          }
          nl = lineBuffer.indexOf("\n");
        }
      } else if (ev.type === "stderr") {
        yield ev;
      } else if (ev.type === "error") {
        yield ev;
        return;
      } else if (ev.type === "done") {
        const rest = lineBuffer.trim();
        if (rest) {
          const delta = extractStreamJsonDelta(rest);
          if (delta) {
            fullText += delta;
            yield { type: "delta", text: delta };
          }
        }
        yield { type: "done", exitCode: ev.exitCode, output: fullText || ev.output };
      }
    }
  },
};
