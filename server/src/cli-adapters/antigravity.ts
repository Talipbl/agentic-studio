import { execQuick, findBinary, spawnStream } from "./process.ts";
import type { CliRunEvent, CliRunInput, CliToolAdapter, CliToolStatus } from "./types.ts";

const LOGIN_HINT =
  "Terminalde 'agy login' komutunu çalıştırıp tarayıcıdan Google / Antigravity hesabınızla giriş yapın.";

// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /\u001b\[[0-9;]*[a-zA-Z]/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, "");
}

function parseAgyModels(stdout: string): string[] {
  const models: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of stripAnsi(stdout).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("Fetching")) {
      continue;
    }
    const token = line.split(/\t|\s+/)[0]?.trim();
    if (token && /^[a-zA-Z0-9][a-zA-Z0-9._-]+$/.test(token) && !seen.has(token)) {
      seen.add(token);
      models.push(token);
    }
  }
  return models;
}

const MAX_WIN_ARG_PROMPT_CHARS = 26_000;

function fitPromptForArg(prompt: string): string {
  if (process.platform !== "win32" || prompt.length <= MAX_WIN_ARG_PROMPT_CHARS) {
    return prompt;
  }
  const head = prompt.slice(0, 14_000);
  const tail = prompt.slice(-11_500);
  return `${head}\n\n[... Windows komut satırı sınırı nedeniyle orta bağlam kısaltıldı ...]\n\n${tail}`;
}

type AgyStreamLine = {
  event?: string;
  conversation_id?: string;
  init?: {
    conversation_id?: string;
  };
  step_update?: {
    conversation_id?: string;
    step_type?: string;
    state?: string;
    text_delta?: string;
    error?: string;
    message?: string;
  };
  result?: {
    conversation_id?: string;
    status?: string;
    response?: string;
    error?: string;
    message?: string;
  };
  error?: string;
  message?: string;
};

function parseAgyStreamLine(line: string):
  | { kind: "session"; sessionId: string }
  | { kind: "delta"; text: string; sessionId?: string }
  | { kind: "activity"; text: string; sessionId?: string }
  | { kind: "result"; text: string; error?: string; sessionId?: string }
  | { kind: "ignore" } {
  const trimmed = line.trim();
  if (!trimmed) {
    return { kind: "ignore" };
  }
  if (!trimmed.startsWith("{")) {
    return { kind: "delta", text: `${line}\n` };
  }
  try {
    const obj = JSON.parse(trimmed) as AgyStreamLine;
    const convId =
      (typeof obj.conversation_id === "string" && obj.conversation_id.trim()) ||
      (typeof obj.init?.conversation_id === "string" && obj.init.conversation_id.trim()) ||
      (typeof obj.step_update?.conversation_id === "string" &&
        obj.step_update.conversation_id.trim()) ||
      (typeof obj.result?.conversation_id === "string" && obj.result.conversation_id.trim()) ||
      undefined;

    if (obj.event === "init" && convId) {
      return { kind: "session", sessionId: convId };
    }
    if (obj.event === "step_update" && obj.step_update) {
      const su = obj.step_update;
      if (su.step_type === "agent_response" && typeof su.text_delta === "string" && su.text_delta) {
        return { kind: "delta", text: su.text_delta, sessionId: convId };
      }
      // Araç çağrıları, dosya yazma, komut çalıştırma gibi ara adımlar metin üretmese de ajanın
      // aktif olduğunu gösterir; Watchdog'un "takıldı" kararı vermemesi için activity olarak bildirilir.
      if (su.step_type && su.step_type !== "agent_response") {
        const label = `${su.step_type}${su.state ? ` (${su.state})` : ""}`;
        return { kind: "activity", text: label, sessionId: convId };
      }
      if (convId) {
        return { kind: "session", sessionId: convId };
      }
      return { kind: "ignore" };
    }
    if (obj.event === "result" && obj.result) {
      const status = typeof obj.result.status === "string" ? obj.result.status.toUpperCase() : "";
      const response = typeof obj.result.response === "string" ? obj.result.response : "";
      const errMsg =
        (typeof obj.result.error === "string" && obj.result.error.trim()) ||
        (typeof obj.result.message === "string" && obj.result.message.trim()) ||
        "";
      if (status && status !== "SUCCESS") {
        return {
          kind: "result",
          text: response,
          error: errMsg || response.trim() || `Antigravity CLI başarısız oldu (${status}).`,
          sessionId: convId,
        };
      }
      return { kind: "result", text: response, sessionId: convId };
    }
    if (obj.event === "error") {
      const errMsg =
        (typeof obj.error === "string" && obj.error.trim()) ||
        (typeof obj.message === "string" && obj.message.trim()) ||
        "Antigravity CLI akış hatası.";
      return { kind: "result", text: "", error: errMsg, sessionId: convId };
    }
    if (convId) {
      return { kind: "session", sessionId: convId };
    }
    return { kind: "ignore" };
  } catch {
    return { kind: "delta", text: `${line}\n` };
  }
}

export const antigravityAdapter: CliToolAdapter = {
  id: "antigravity",
  name: "Antigravity CLI (agy)",
  description:
    "Resmi Google Antigravity CLI ('agy') — Gemini ve Claude modelleriyle yerel oturumlu ajanlı görevler yürütür.",
  binary: "agy",
  optional: false,
  loginHint: LOGIN_HINT,

  async listModels(): Promise<string[]> {
    const binaryPath = await findBinary("agy", "MAR_AGY_BIN");
    if (!binaryPath) {
      return [];
    }
    const res = await execQuick(binaryPath, ["models"], 10_000);
    if (res.exitCode !== 0 || !res.stdout) {
      return [];
    }
    return parseAgyModels(res.stdout);
  },

  async checkStatus(): Promise<CliToolStatus> {
    const binaryPath = await findBinary("agy", "MAR_AGY_BIN");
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
        detail: "Antigravity CLI ('agy') kurulu değil.",
        loginHint:
          "PowerShell'de: irm https://antigravity.google/cli/install.ps1 | iex çalıştırıp 'agy login' yapın.",
        binaryPath: null,
        models: [],
      };
    }

    const res = await execQuick(binaryPath, ["models"], 10_000);
    const combined = stripAnsi(`${res.stdout}\n${res.stderr}`).trim();
    const lower = combined.toLowerCase();
    const models = res.exitCode === 0 ? parseAgyModels(res.stdout) : [];
    const unauth =
      res.exitCode !== 0 ||
      lower.includes("not logged in") ||
      lower.includes("authentication required") ||
      lower.includes("unauthenticated");

    if (unauth || models.length === 0) {
      return {
        id: this.id,
        name: this.name,
        description: this.description,
        binary: this.binary,
        optional: this.optional,
        state: "auth_required",
        installed: true,
        authenticated: false,
        detail: combined || "Antigravity CLI kurulu ancak oturum açılmamış.",
        loginHint: LOGIN_HINT,
        binaryPath,
        models: [],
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
      detail: `Antigravity oturumu aktif (${models.length} model kullanılabilir).`,
      loginHint: LOGIN_HINT,
      binaryPath,
      models,
    };
  },

  async *run(input: CliRunInput): AsyncGenerator<CliRunEvent> {
    const status = await this.checkStatus();
    if (!status.installed || !status.binaryPath) {
      yield { type: "error", message: `Antigravity CLI kurulu değil. ${status.loginHint}` };
      return;
    }
    if (!status.authenticated) {
      yield { type: "error", message: `Antigravity CLI için giriş gerekli. ${LOGIN_HINT}` };
      return;
    }

    const args = ["--output-format", "stream-json"];
    if (input.model?.trim()) {
      args.push("--model", input.model.trim());
    }
    if (input.sessionId?.trim()) {
      args.push("--conversation", input.sessionId.trim());
    }
    if (input.mode === "plan" || input.mode === "ask") {
      // Headless (-p) modda onay soracak etkileşimli terminal olmadığı için
      // plan modunda da salt-okuma araç izinlerinin otomatik reddedilmesini önle.
      args.push("--mode", "plan", "--dangerously-skip-permissions");
    } else {
      args.push("--mode", "auto", "--dangerously-skip-permissions");
    }
    args.push("-p", fitPromptForArg(input.prompt));

    let lineBuffer = "";
    let emittedText = "";
    let resultFallback = "";
    let resultError: string | null = null;
    let emittedSessionId: string | null = null;
    let stderrText = "";

    const handleLine = (rawLine: string): CliRunEvent[] => {
      const parsed = parseAgyStreamLine(rawLine);
      const events: CliRunEvent[] = [];
      if (parsed.kind === "session") {
        if (parsed.sessionId !== emittedSessionId) {
          emittedSessionId = parsed.sessionId;
          events.push({ type: "session", sessionId: parsed.sessionId });
        }
        return events;
      }
      if (parsed.kind === "delta") {
        if (parsed.sessionId && parsed.sessionId !== emittedSessionId) {
          emittedSessionId = parsed.sessionId;
          events.push({ type: "session", sessionId: parsed.sessionId });
        }
        emittedText += parsed.text;
        events.push({ type: "delta", text: parsed.text });
        return events;
      }
      if (parsed.kind === "activity") {
        if (parsed.sessionId && parsed.sessionId !== emittedSessionId) {
          emittedSessionId = parsed.sessionId;
          events.push({ type: "session", sessionId: parsed.sessionId });
        }
        events.push({ type: "activity", text: parsed.text });
        return events;
      }
      if (parsed.kind === "result") {
        if (parsed.sessionId && parsed.sessionId !== emittedSessionId) {
          emittedSessionId = parsed.sessionId;
          events.push({ type: "session", sessionId: parsed.sessionId });
        }
        if (parsed.text) {
          resultFallback = parsed.text;
        }
        if (parsed.error) {
          resultError = parsed.error;
        }
      }
      return events;
    };

    for await (const ev of spawnStream(status.binaryPath, args, {
      cwd: input.workspaceDir,
      signal: input.signal,
      timeoutMs: input.timeoutMs ?? 240_000,
    })) {
      if (ev.type === "delta") {
        yield { type: "raw", stream: "stdout", text: ev.text };
        lineBuffer += ev.text;
        const lines = lineBuffer.split(/\r?\n/);
        lineBuffer = lines.pop() ?? "";
        for (const line of lines) {
          for (const outEv of handleLine(line)) {
            yield outEv;
          }
        }
      } else if (ev.type === "stderr") {
        if (stderrText.length < 8_000) {
          stderrText += ev.text;
        }
        yield { type: "raw", stream: "stderr", text: ev.text };
        yield ev;
      } else if (ev.type === "error") {
        yield ev;
        return;
      } else if (ev.type === "done") {
        if (lineBuffer.trim()) {
          for (const outEv of handleLine(lineBuffer)) {
            yield outEv;
          }
          lineBuffer = "";
        }
        if (!emittedText.trim() && resultFallback.trim()) {
          emittedText = resultFallback;
          yield { type: "delta", text: resultFallback };
        }
        if (resultError && !emittedText.trim()) {
          yield { type: "error", message: resultError };
          return;
        }
        if (!emittedText.trim() && stderrText.trim()) {
          yield { type: "error", message: stripAnsi(stderrText).trim() };
          return;
        }
        yield { type: "done", exitCode: ev.exitCode, output: emittedText };
      }
    }
  },
};
