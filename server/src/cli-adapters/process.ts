import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";
import type { CliRunEvent } from "./types.ts";

const DEFAULT_TIMEOUT_MS = 180_000;

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function buildSpawnSpec(binPath: string, args: string[]): { command: string; args: string[] } {
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(binPath)) {
    return { command: "cmd.exe", args: ["/d", "/s", "/c", binPath, ...args] };
  }
  return { command: binPath, args };
}

export async function execQuick(
  binPath: string,
  args: string[],
  timeoutMs = 8_000,
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const spec = buildSpawnSpec(binPath, args);
    const child = spawn(spec.command, spec.args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let finished = false;

    const done = (exitCode: number | null) => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      resolve({ exitCode, stdout: stdout.trim(), stderr: stderr.trim() });
    };

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < 16_384) {
        stdout += chunk.toString("utf8");
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 16_384) {
        stderr += chunk.toString("utf8");
      }
    });

    const timer = setTimeout(() => {
      child.kill();
      done(-1);
    }, timeoutMs);

    child.on("error", () => done(-1));
    child.on("close", (code) => done(code));
  });
}

export async function findBinary(binary: string, envOverrideKey?: string): Promise<string | null> {
  if (envOverrideKey) {
    const override = process.env[envOverrideKey]?.trim();
    if (override && (await fileExists(override))) {
      return override;
    }
  }

  const lookupCmd = process.platform === "win32" ? "where.exe" : "which";
  const found = await execQuick(lookupCmd, [binary], 4_000);
  if (found.exitCode === 0 && found.stdout) {
    const candidates = found.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (process.platform === "win32") {
      const preferred =
        candidates.find((item) => /\.(exe|cmd|bat)$/i.test(item)) ?? candidates[0];
      if (preferred) {
        return preferred;
      }
    } else if (candidates[0]) {
      return candidates[0];
    }
  }

  if (process.platform === "win32") {
    const dirs = [
      process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "agy", "bin") : "",
      process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "cursor-agent") : "",
      process.env.LOCALAPPDATA
        ? join(process.env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin")
        : "",
      process.env.USERPROFILE
        ? join(process.env.USERPROFILE, ".codex", "plugins", ".plugin-appserver")
        : "",
      process.env.APPDATA ? join(process.env.APPDATA, "npm") : "",
      process.env.USERPROFILE ? join(process.env.USERPROFILE, ".local", "bin") : "",
    ].filter(Boolean);

    for (const dir of dirs) {
      for (const ext of [".exe", ".cmd", ".bat"]) {
        const candidate = join(dir, `${binary}${ext}`);
        if (await fileExists(candidate)) {
          return candidate;
        }
      }
    }
  }

  return null;
}

const MAX_CLI_RETRIES = 2;
const CLI_RETRY_DELAYS_MS = [500, 1200];

function isTransientCliFailure(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("zaman aşımı") ||
    lower.includes("timeout") ||
    lower.includes("econnreset") ||
    lower.includes("etimedout") ||
    lower.includes("network") ||
    lower.includes("502") ||
    lower.includes("503") ||
    lower.includes("504") ||
    lower.includes("rate limit")
  );
}

export async function* spawnStream(
  binPath: string,
  args: string[],
  options: {
    cwd: string;
    stdinText?: string;
    signal: AbortSignal;
    timeoutMs?: number;
    maxRetries?: number;
  },
): AsyncGenerator<CliRunEvent> {
  const maxRetries = options.maxRetries ?? MAX_CLI_RETRIES;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let emittedOutput = false;
    let transientError: string | null = null;
    for await (const event of spawnStreamOnce(binPath, args, options)) {
      if (event.type === "delta" && event.text) {
        emittedOutput = true;
      }
      if (
        event.type === "error" &&
        !emittedOutput &&
        !options.signal.aborted &&
        attempt < maxRetries &&
        isTransientCliFailure(event.message)
      ) {
        transientError = event.message;
        break;
      }
      yield event;
    }
    if (!transientError) {
      return;
    }
    const delay = CLI_RETRY_DELAYS_MS[attempt] ?? 1200;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

async function* spawnStreamOnce(
  binPath: string,
  args: string[],
  options: {
    cwd: string;
    stdinText?: string;
    signal: AbortSignal;
    timeoutMs?: number;
  },
): AsyncGenerator<CliRunEvent> {
  const spec = buildSpawnSpec(binPath, args);
  const child = spawn(spec.command, spec.args, {
    cwd: options.cwd,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });

  const queue: CliRunEvent[] = [];
  let notify: (() => void) | null = null;
  let ended = false;
  let fullStdout = "";
  let fullStderr = "";
  let timedOut = false;

  const push = (event: CliRunEvent) => {
    queue.push(event);
    notify?.();
    notify = null;
  };

  const finish = () => {
    ended = true;
    notify?.();
    notify = null;
  };

function killProcessTree(child: ReturnType<typeof spawn>): void {
  const pid = child.pid;
  if (process.platform === "win32" && pid) {
    try {
      const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      killer.unref();
    } catch {
      // fallback
    }
  }
  try {
    child.kill();
  } catch {
    // zaten kapandı
  }
}

  const timer = setTimeout(() => {
    timedOut = true;
    killProcessTree(child);
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  const onAbort = () => {
    killProcessTree(child);
  };
  if (options.signal.aborted) {
    killProcessTree(child);
  } else {
    options.signal.addEventListener("abort", onAbort, { once: true });
  }

  child.stdout.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    fullStdout += text;
    push({ type: "delta", text });
  });

  child.stderr.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    fullStderr += text;
    push({ type: "stderr", text });
  });

  child.on("error", (error) => {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", onAbort);
    push({ type: "error", message: `Araç başlatılamadı: ${error.message}` });
    finish();
  });

  child.on("close", (code) => {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", onAbort);
    if (options.signal.aborted) {
      finish();
      return;
    }
    if (timedOut) {
      push({ type: "error", message: "Araç zaman aşımına uğradı." });
      finish();
      return;
    }
    const exitCode = code ?? 0;
    if (exitCode !== 0 && !fullStdout.trim()) {
      push({
        type: "error",
        message: fullStderr.trim() || `Araç hata kodu ile çıktı (${exitCode}).`,
      });
    } else {
      push({ type: "done", exitCode, output: fullStdout });
    }
    finish();
  });

  if (options.stdinText !== undefined) {
    child.stdin.write(options.stdinText);
  }
  child.stdin.end();

  while (!ended || queue.length > 0) {
    if (queue.length > 0) {
      yield queue.shift()!;
      continue;
    }
    await new Promise<void>((resolve) => {
      notify = resolve;
    });
  }
}
