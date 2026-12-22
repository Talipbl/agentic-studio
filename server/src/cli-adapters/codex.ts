import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { execQuick, findBinary, spawnStream } from "./process.ts";
import type { CliRunEvent, CliRunInput, CliToolAdapter, CliToolStatus } from "./types.ts";

const LOGIN_HINT = "Terminalde 'codex login' çalıştırıp ChatGPT hesabınızla giriş yapın.";

async function readCachedCodexModels(): Promise<string[]> {
  const codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
  const cachePath = join(codexHome, "models_cache.json");
  try {
    const raw = await readFile(cachePath, "utf8");
    const parsed = JSON.parse(raw) as {
      models?: Array<{ slug?: unknown; id?: unknown; visibility?: unknown }>;
    };
    if (!Array.isArray(parsed.models)) {
      return [];
    }
    const visible: string[] = [];
    const fallback: string[] = [];
    const seenVisible = new Set<string>();
    const seenFallback = new Set<string>();

    for (const item of parsed.models) {
      const slug =
        typeof item?.slug === "string" && item.slug.trim()
          ? item.slug.trim()
          : typeof item?.id === "string" && item.id.trim()
            ? item.id.trim()
            : "";
      if (!slug) continue;
      if (!seenFallback.has(slug)) {
        seenFallback.add(slug);
        fallback.push(slug);
      }
      if (item?.visibility === "list" && !seenVisible.has(slug)) {
        seenVisible.add(slug);
        visible.push(slug);
      }
    }
    return visible.length > 0 ? visible : fallback;
  } catch {
    return [];
  }
}

export const codexAdapter: CliToolAdapter = {
  id: "codex",
  name: "Codex",
  description: "OpenAI Codex CLI — ChatGPT oturumuyla kodlama görevleri çalıştırır.",
  binary: "codex",
  optional: false,
  loginHint: LOGIN_HINT,

  async listModels(): Promise<string[]> {
    const binaryPath = await findBinary("codex", "MAR_CODEX_BIN");
    if (!binaryPath) {
      return [];
    }
    return readCachedCodexModels();
  },

  async checkStatus(): Promise<CliToolStatus> {
    const binaryPath = await findBinary("codex", "MAR_CODEX_BIN");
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
        detail: "codex komutu PATH üzerinde bulunamadı.",
        loginHint: LOGIN_HINT,
        binaryPath: null,
        models: [],
      };
    }

    const res = await execQuick(binaryPath, ["login", "status"]);
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    const lower = combined.toLowerCase();
    const unauth =
      lower.includes("not logged in") ||
      lower.includes("unauthenticated") ||
      lower.includes("login required") ||
      res.exitCode !== 0;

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
        detail: combined || "Codex kurulu ancak oturum açılmamış.",
        loginHint: LOGIN_HINT,
        binaryPath,
        models: [],
      };
    }

    const models = await readCachedCodexModels();

    return {
      id: this.id,
      name: this.name,
      description: this.description,
      binary: this.binary,
      optional: this.optional,
      state: "ready",
      installed: true,
      authenticated: true,
      detail: combined || "ChatGPT oturumu aktif.",
      loginHint: LOGIN_HINT,
      binaryPath,
      models,
    };
  },

  async *run(input: CliRunInput): AsyncGenerator<CliRunEvent> {
    const status = await this.checkStatus();
    if (!status.installed || !status.binaryPath) {
      yield { type: "error", message: `Codex kurulu değil. ${LOGIN_HINT}` };
      return;
    }
    if (!status.authenticated) {
      yield { type: "error", message: `Codex için giriş gerekli. ${LOGIN_HINT}` };
      return;
    }

    const binaryPath = status.binaryPath;
    // codex exec varsayılanı salt okunur sandbox'tır; kodlama (agent) modunda çalışma klasörüne yazma yetkisi
    // verilmezse ajan dosya oluşturamaz. "exec resume" --sandbox bayrağını kabul etmediği için -c override kullanılır.
    const sandboxMode = input.mode === "plan" || input.mode === "ask" ? "read-only" : "workspace-write";
    const sandboxArgs = ["-c", `sandbox_mode="${sandboxMode}"`];

    const isStaleResumeError = (msg: string): boolean =>
      /thread\/resume|no rollout found|rollout.*not found|thread.*not found/i.test(msg);

    const runCodexPass = async function* (
      sessionId: string | null,
    ): AsyncGenerator<CliRunEvent | { type: "_stale_resume"; message: string }> {
      const args = sessionId
        ? ["exec", "resume", "--skip-git-repo-check", "--json", ...sandboxArgs]
        : ["exec", "--skip-git-repo-check", "--json", ...sandboxArgs];
      if (input.model?.trim()) {
        args.push("--model", input.model.trim());
      }
      if (sessionId) {
        args.push(sessionId);
      }
      args.push("-");

      let lineBuffer = "";
      let emittedText = "";
      let emittedSessionId: string | null = null;
      let stderrText = "";

      const parseCodexLine = (rawLine: string): CliRunEvent[] => {
        const trimmed = rawLine.trim();
        if (!trimmed) return [];
        if (!trimmed.startsWith("{")) {
          emittedText += `${rawLine}\n`;
          return [{ type: "delta", text: `${rawLine}\n` }];
        }
        try {
          const obj = JSON.parse(trimmed) as {
            type?: string;
            thread_id?: string;
            session_id?: string;
            message?: string;
            error?: { message?: string } | string;
            delta?: string;
            text?: string;
            item?: {
              type?: string;
              text?: string;
              command?: string;
              aggregated_output?: string;
              status?: string;
              content?: Array<{ type?: string; text?: string }>;
            };
          };
          const events: CliRunEvent[] = [];
          const sid =
            (typeof obj.thread_id === "string" && obj.thread_id.trim()) ||
            (typeof obj.session_id === "string" && obj.session_id.trim()) ||
            null;
          if (sid && sid !== emittedSessionId) {
            emittedSessionId = sid;
            events.push({ type: "session", sessionId: sid });
          }

          if (obj.type === "error" || obj.type === "turn.failed") {
            const msg =
              (typeof obj.error === "string" ? obj.error : obj.error?.message) ||
              obj.message ||
              "Codex yürütme hatası.";
            events.push({ type: "error", message: msg });
            return events;
          }

          if (typeof obj.delta === "string" && obj.delta) {
            emittedText += obj.delta;
            events.push({ type: "delta", text: obj.delta });
            return events;
          }

          if (
            (obj.type === "item.completed" || obj.type === "item.updated") &&
            obj.item &&
            (obj.item.type === "agent_message" || obj.item.type === "message")
          ) {
            const text =
              typeof obj.item.text === "string" && obj.item.text
                ? obj.item.text
                : Array.isArray(obj.item.content)
                  ? obj.item.content
                      .filter((part) => typeof part?.text === "string")
                      .map((part) => part.text)
                      .join("")
                  : "";
            if (text) {
              const toEmit =
                emittedText && text.startsWith(emittedText) ? text.slice(emittedText.length) : text;
              if (toEmit) {
                emittedText += toEmit;
                events.push({ type: "delta", text: toEmit });
              }
            }
            return events;
          }

          // Araç çağrısı, komut yürütme, dosya değişikliği ve düşünme satırlarını canlı CLI etkinliği olarak ilet
          if (
            obj.item &&
            obj.item.type &&
            obj.item.type !== "agent_message" &&
            obj.item.type !== "message"
          ) {
            const detail =
              (typeof obj.item.command === "string" && obj.item.command.trim()) ||
              (typeof obj.item.text === "string" && obj.item.text.trim()) ||
              (typeof obj.item.aggregated_output === "string" &&
                obj.item.aggregated_output.trim().slice(0, 200)) ||
              "";
            const statusLabel = obj.item.status ? ` (${obj.item.status})` : "";
            const label = detail
              ? `[${obj.item.type}${statusLabel}] ${detail.slice(0, 240)}`
              : `[${obj.item.type}${statusLabel}]`;
            events.push({ type: "activity", text: label });
          }
          return events;
        } catch {
          emittedText += `${rawLine}\n`;
          return [{ type: "delta", text: `${rawLine}\n` }];
        }
      };

      for await (const ev of spawnStream(binaryPath, args, {
        cwd: input.workspaceDir,
        stdinText: input.prompt,
        signal: input.signal,
        timeoutMs: input.timeoutMs,
      })) {
        if (ev.type === "delta") {
          yield { type: "raw", stream: "stdout", text: ev.text };
          lineBuffer += ev.text;
          const lines = lineBuffer.split(/\r?\n/);
          lineBuffer = lines.pop() ?? "";
          for (const line of lines) {
            for (const parsedEv of parseCodexLine(line)) {
              if (
                parsedEv.type === "error" &&
                sessionId &&
                !emittedText.trim() &&
                isStaleResumeError(parsedEv.message)
              ) {
                yield { type: "_stale_resume", message: parsedEv.message };
                return;
              }
              yield parsedEv;
              if (parsedEv.type === "error") {
                return;
              }
            }
          }
        } else if (ev.type === "stderr") {
          if (stderrText.length < 8_000) {
            stderrText += ev.text;
          }
          yield { type: "raw", stream: "stderr", text: ev.text };
          yield ev;
        } else if (ev.type === "error") {
          if (sessionId && !emittedText.trim() && isStaleResumeError(ev.message)) {
            yield { type: "_stale_resume", message: ev.message };
            return;
          }
          yield ev;
          return;
        } else if (ev.type === "done") {
          if (lineBuffer.trim()) {
            for (const parsedEv of parseCodexLine(lineBuffer)) {
              if (
                parsedEv.type === "error" &&
                sessionId &&
                !emittedText.trim() &&
                isStaleResumeError(parsedEv.message)
              ) {
                yield { type: "_stale_resume", message: parsedEv.message };
                return;
              }
              yield parsedEv;
              if (parsedEv.type === "error") {
                return;
              }
            }
            lineBuffer = "";
          }
          if (!emittedText.trim() && stderrText.trim()) {
            if (sessionId && isStaleResumeError(stderrText)) {
              yield { type: "_stale_resume", message: stderrText.trim() };
              return;
            }
            yield { type: "error", message: stderrText.trim() };
            return;
          }
          yield { type: "done", exitCode: ev.exitCode, output: emittedText || ev.output };
        }
      }
    };

    const requestedSession = input.sessionId?.trim() || null;
    let needsFreshSession = false;
    for await (const ev of runCodexPass(requestedSession)) {
      if (ev.type === "_stale_resume") {
        needsFreshSession = true;
        yield {
          type: "activity",
          text: "[session] Önceki Codex oturumu bulunamadı; taze oturum başlatılıyor...",
        };
        break;
      }
      yield ev;
    }

    if (needsFreshSession && !input.signal.aborted) {
      for await (const ev of runCodexPass(null)) {
        if (ev.type === "_stale_resume") {
          yield { type: "error", message: ev.message };
          return;
        }
        yield ev;
      }
    }
  },
};
