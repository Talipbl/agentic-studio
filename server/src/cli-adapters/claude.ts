import { execQuick, findBinary, spawnStream } from "./process.ts";
import type { CliRunEvent, CliRunInput, CliToolAdapter, CliToolStatus } from "./types.ts";

const LOGIN_HINT = "Terminalde 'claude auth login' komutunu çalıştırıp giriş yapın.";

export const claudeAdapter: CliToolAdapter = {
  id: "claude",
  name: "Claude Code",
  description: "Anthropic Claude Code CLI — makine oturumuyla 'claude -p' üzerinden çalışır.",
  binary: "claude",
  optional: false,
  loginHint: LOGIN_HINT,

  async checkStatus(): Promise<CliToolStatus> {
    const binaryPath = await findBinary("claude", "MAR_CLAUDE_BIN");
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
        detail: "claude komutu PATH üzerinde bulunamadı.",
        loginHint: LOGIN_HINT,
        binaryPath: null,
      };
    }

    const res = await execQuick(binaryPath, ["auth", "status", "--text"]);
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    const lower = combined.toLowerCase();
    const unauth =
      res.exitCode !== 0 ||
      lower.includes("not logged in") ||
      lower.includes("logged in: false") ||
      lower.includes('"loggedin":false') ||
      lower.includes("unauthenticated");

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
        detail: combined || "Claude Code kurulu ancak oturum açılmamış.",
        loginHint: LOGIN_HINT,
        binaryPath,
      };
    }

    return {
      id: this.id,
      name: this.name,
      description: this.description,
      binary: this.binary,
      optional: this.optional,
      state: "ready",
      installed: true,
      authenticated: true,
      detail: combined || "Claude Code oturumu aktif.",
      loginHint: LOGIN_HINT,
      binaryPath,
    };
  },

  async *run(input: CliRunInput): AsyncGenerator<CliRunEvent> {
    const status = await this.checkStatus();
    if (!status.installed || !status.binaryPath) {
      yield { type: "error", message: `Claude Code kurulu değil. ${LOGIN_HINT}` };
      return;
    }
    if (!status.authenticated) {
      yield { type: "error", message: `Claude Code için giriş gerekli. ${LOGIN_HINT}` };
      return;
    }

    const args = ["-p", "--output-format", "stream-json", "--verbose"];
    if (input.model?.trim()) {
      args.push("--model", input.model.trim());
    }
    if (input.sessionId?.trim()) {
      args.push("--resume", input.sessionId.trim());
    }

    let lineBuffer = "";
    let emittedText = "";
    let emittedSessionId: string | null = null;
    let stderrText = "";

    const parseClaudeLine = (rawLine: string): CliRunEvent[] => {
      const trimmed = rawLine.trim();
      if (!trimmed) return [];
      if (!trimmed.startsWith("{")) {
        emittedText += `${rawLine}\n`;
        return [{ type: "delta", text: `${rawLine}\n` }];
      }
      try {
        const obj = JSON.parse(trimmed) as {
          type?: string;
          session_id?: string;
          result?: string;
          is_error?: boolean;
          message?: { content?: Array<{ type?: string; text?: string }> };
          delta?: { text?: string };
        };
        const events: CliRunEvent[] = [];
        if (typeof obj.session_id === "string" && obj.session_id.trim() && obj.session_id !== emittedSessionId) {
          emittedSessionId = obj.session_id.trim();
          events.push({ type: "session", sessionId: emittedSessionId });
        }
        if (obj.type === "assistant" && Array.isArray(obj.message?.content)) {
          const text = obj.message.content
            .filter((part) => part.type === "text" && typeof part.text === "string")
            .map((part) => part.text)
            .join("");
          if (text) {
            emittedText += text;
            events.push({ type: "delta", text });
          }
        } else if (typeof obj.delta?.text === "string" && obj.delta.text) {
          emittedText += obj.delta.text;
          events.push({ type: "delta", text: obj.delta.text });
        } else if (obj.type === "result") {
          if (obj.is_error && typeof obj.result === "string" && obj.result.trim()) {
            events.push({ type: "error", message: obj.result.trim() });
          } else if (!emittedText.trim() && typeof obj.result === "string" && obj.result.trim()) {
            emittedText += obj.result;
            events.push({ type: "delta", text: obj.result });
          }
        }
        return events;
      } catch {
        emittedText += `${rawLine}\n`;
        return [{ type: "delta", text: `${rawLine}\n` }];
      }
    };

    for await (const ev of spawnStream(status.binaryPath, args, {
      cwd: input.workspaceDir,
      stdinText: input.prompt,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    })) {
      if (ev.type === "delta") {
        lineBuffer += ev.text;
        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop() ?? "";
        for (const line of lines) {
          for (const parsedEv of parseClaudeLine(line)) {
            yield parsedEv;
            if (parsedEv.type === "error") return;
          }
        }
      } else if (ev.type === "stderr") {
        if (stderrText.length < 8_000) stderrText += ev.text;
        yield ev;
      } else if (ev.type === "error") {
        yield ev;
        return;
      } else if (ev.type === "done") {
        if (lineBuffer.trim()) {
          for (const parsedEv of parseClaudeLine(lineBuffer)) {
            yield parsedEv;
            if (parsedEv.type === "error") return;
          }
        }
        if (!emittedText.trim() && stderrText.trim()) {
          yield { type: "error", message: stderrText.trim() };
          return;
        }
        yield { type: "done", exitCode: ev.exitCode, output: emittedText || ev.output };
      }
    }
  },
};
