import { spawn } from "node:child_process";
import type { CompiledHook, HookOutput, HookPermission, HookRunResult } from "./types.ts";

const MAX_HOOK_STDOUT_BYTES = 65_536;
const MAX_HOOK_STDERR_BYTES = 16_384;

function buildSpawnSpec(argv: string[]): { command: string; args: string[] } {
  const [bin, ...rest] = argv;
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    return { command: "cmd.exe", args: ["/d", "/s", "/c", bin, ...rest] };
  }
  return { command: bin, args: rest };
}

function normalizePermission(value: unknown): HookPermission | undefined {
  if (value === "allow" || value === "deny" || value === "ask") {
    return value;
  }
  return undefined;
}

export function summarizeHookProcessError(stderr: string, fallback: string): string {
  const text = stderr.trim();
  if (!text) return fallback;
  const missing = text.match(/Cannot find module '([^']+)'/);
  if (missing) {
    return `Hook script bulunamadı: ${missing[1]}`;
  }
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith("at ") && line !== "^");
  return firstLine || fallback;
}

function parseHookOutput(stdout: string): { ok: true; data: HookOutput } | { ok: false; error: string } {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return { ok: true, data: {} };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "Hook stdout JSON nesnesi olmalıdır." };
    }
    const obj = parsed as Record<string, unknown>;
    const data: HookOutput = {};
    const perm = normalizePermission(obj.permission);
    if (perm) data.permission = perm;
    if (typeof obj.user_message === "string") data.user_message = obj.user_message;
    if (typeof obj.agent_message === "string") data.agent_message = obj.agent_message;
    if (obj.updated_input && typeof obj.updated_input === "object" && !Array.isArray(obj.updated_input)) {
      data.updated_input = obj.updated_input as Record<string, unknown>;
    }
    if (typeof obj.updated_prompt === "string") data.updated_prompt = obj.updated_prompt;
    if (typeof obj.additional_context === "string") data.additional_context = obj.additional_context;
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: `Hook stdout geçersiz JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function runCommandHook(
  hook: CompiledHook,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<HookRunResult> {
  return new Promise<HookRunResult>((resolvePromise) => {
    const spec = buildSpawnSpec(hook.argv);
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(spec.command, spec.args, {
        cwd: hook.rootDir,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      const msg = `Hook başlatılamadı (${hook.command}): ${err instanceof Error ? err.message : String(err)}`;
      resolvePromise({
        ok: false,
        permission: hook.failClosed ? "deny" : "allow",
        userMessage: hook.failClosed ? msg : undefined,
        agentMessage: hook.failClosed ? msg : undefined,
        error: msg,
      });
      return;
    }

    let stdout = "";
    let stderr = "";
    let finished = false;
    let timedOut = false;

    const finish = (result: HookRunResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
      resolvePromise(result);
    };

    const killChild = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
      const msg = `Hook zaman aşımına uğradı (${hook.command}, ${hook.timeoutMs}ms).`;
      finish({
        ok: false,
        permission: hook.failClosed ? "deny" : "allow",
        userMessage: hook.failClosed ? msg : undefined,
        agentMessage: hook.failClosed ? msg : undefined,
        error: msg,
      });
    }, hook.timeoutMs);

    const onAbort = () => {
      killChild();
      finish({
        ok: false,
        permission: hook.failClosed ? "deny" : "allow",
        error: `Hook iptal edildi (${hook.command}).`,
      });
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_HOOK_STDOUT_BYTES) {
        stdout += chunk.toString("utf8").slice(0, MAX_HOOK_STDOUT_BYTES - stdout.length);
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_HOOK_STDERR_BYTES) {
        stderr += chunk.toString("utf8").slice(0, MAX_HOOK_STDERR_BYTES - stderr.length);
      }
    });

    child.on("error", (err) => {
      const msg = `Hook çalışma hatası (${hook.command}): ${err.message}`;
      finish({
        ok: false,
        permission: hook.failClosed ? "deny" : "allow",
        userMessage: hook.failClosed ? msg : undefined,
        agentMessage: hook.failClosed ? msg : undefined,
        error: msg,
      });
    });

    child.on("close", (code) => {
      if (timedOut) return;

      if (code === 2) {
        const parsed = parseHookOutput(stdout);
        const data = parsed.ok ? parsed.data : {};
        const fallbackMsg = summarizeHookProcessError(
          stderr,
          `Hook işlemi engelledi (${hook.command}).`,
        );
        finish({
          ok: true,
          permission: "deny",
          userMessage: data.user_message ?? fallbackMsg,
          agentMessage: data.agent_message ?? data.user_message ?? fallbackMsg,
        });
        return;
      }

      if (code !== 0) {
        const msg = summarizeHookProcessError(
          stderr,
          `Hook çalıştırılamadı (${hook.command}, kod=${String(code)}).`,
        );
        finish({
          ok: false,
          permission: hook.failClosed ? "deny" : "allow",
          userMessage: hook.failClosed ? msg : undefined,
          agentMessage: hook.failClosed ? msg : undefined,
          error: msg,
        });
        return;
      }

      const parsed = parseHookOutput(stdout);
      if (!parsed.ok) {
        const msg = `${parsed.error} (${hook.command})`;
        finish({
          ok: false,
          permission: hook.failClosed ? "deny" : "allow",
          userMessage: hook.failClosed ? msg : undefined,
          agentMessage: hook.failClosed ? msg : undefined,
          error: msg,
        });
        return;
      }

      finish({
        ok: true,
        permission: parsed.data.permission ?? "allow",
        userMessage: parsed.data.user_message,
        agentMessage: parsed.data.agent_message,
        updatedInput: parsed.data.updated_input,
        updatedPrompt: parsed.data.updated_prompt,
        additionalContext: parsed.data.additional_context,
      });
    });

    try {
      child.stdin?.write(JSON.stringify(payload));
      child.stdin?.end();
    } catch {
      // process may have exited before reading stdin
    }
  });
}
