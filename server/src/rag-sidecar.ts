import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const RAG_HOST = process.env.MAR_RAG_HOST ?? "127.0.0.1";
const RAG_PORT = Number(process.env.MAR_RAG_PORT ?? "47822");
export const RAG_SIDECAR_URL = process.env.MAR_RAG_URL ?? `http://${RAG_HOST}:${RAG_PORT}`;

export type RagSidecarHealth = {
  reachable: boolean;
  engine?: string;
  embedding?: string;
};

type SidecarJob = {
  status: string;
  fileCount?: number;
  chunkCount?: number;
  embeddingMode?: string;
  error?: string | null;
};

let child: ChildProcess | null = null;
let starting: Promise<boolean> | null = null;
let consecutiveRestartFailures = 0;
const MAX_RESTART_ATTEMPTS = 3;
let alertHandler: ((event: { kind: "down" | "recovered"; message: string }) => void) | null = null;

export function setSidecarAlertHandler(
  handler: ((event: { kind: "down" | "recovered"; message: string }) => void) | null,
): void {
  alertHandler = handler;
}

export function resetSidecarRestartCounter(): void {
  consecutiveRestartFailures = 0;
}

/**
 * Yan servisin sağlığını kontrol eder; erişilemezse en fazla 3 kez kontrollü yeniden başlatır.
 */
export async function checkAndRecoverRagSidecar(): Promise<boolean> {
  if (process.env.MAR_RAG_SIDECAR === "0") {
    return false;
  }
  const health = await getRagSidecarHealth();
  if (health.reachable) {
    if (consecutiveRestartFailures > 0) {
      consecutiveRestartFailures = 0;
      alertHandler?.({ kind: "recovered", message: "Python RAG yan servisi yeniden erişilebilir." });
    }
    return true;
  }
  if (consecutiveRestartFailures >= MAX_RESTART_ATTEMPTS) {
    return false;
  }
  consecutiveRestartFailures += 1;
  alertHandler?.({
    kind: "down",
    message: `Python RAG yan servisine ulaşılamıyor; yeniden başlatma denemesi (${consecutiveRestartFailures}/${MAX_RESTART_ATTEMPTS}).`,
  });
  stopRagSidecar();
  const ok = await ensureRagSidecar();
  if (ok) {
    consecutiveRestartFailures = 0;
    alertHandler?.({ kind: "recovered", message: "Python RAG yan servisi otomatik olarak kurtarıldı." });
  }
  return ok;
}

function projectRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

function sidecarPython(): string | null {
  const override = process.env.MAR_RAG_PYTHON?.trim();
  if (override && existsSync(override)) {
    return override;
  }
  const venv = join(projectRoot(), "rag-service", ".venv", "Scripts", "python.exe");
  return existsSync(venv) ? venv : null;
}

async function fetchJson<T>(path: string, init?: RequestInit, timeoutMs = 8000): Promise<T> {
  const response = await fetch(`${RAG_SIDECAR_URL}${path}`, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(text || `RAG yan servisi ${response.status} döndürdü.`);
  }
  return (await response.json()) as T;
}

export async function getRagSidecarHealth(): Promise<RagSidecarHealth> {
  try {
    const body = await fetchJson<{ engine?: string; embedding?: string }>("/health", undefined, 1500);
    return { reachable: true, engine: body.engine, embedding: body.embedding };
  } catch {
    return { reachable: false };
  }
}

export async function ensureRagSidecar(): Promise<boolean> {
  if (process.env.MAR_RAG_SIDECAR === "0") {
    return false;
  }
  const current = await getRagSidecarHealth();
  if (current.reachable) {
    return true;
  }
  if (starting) {
    return starting;
  }
  starting = startSidecarProcess();
  try {
    return await starting;
  } finally {
    starting = null;
  }
}

async function startSidecarProcess(): Promise<boolean> {
  const python = sidecarPython();
  const entry = join(projectRoot(), "rag-service", "run.py");
  if (!python || !existsSync(entry)) {
    return false;
  }

  child = spawn(python, [entry], {
    cwd: join(projectRoot(), "rag-service"),
    env: {
      ...process.env,
      MAR_RAG_HOST: RAG_HOST,
      MAR_RAG_PORT: String(RAG_PORT),
    },
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("exit", () => {
    child = null;
  });

  const started = Date.now();
  while (Date.now() - started < 25_000) {
    const health = await getRagSidecarHealth();
    if (health.reachable) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

export function stopRagSidecar(): void {
  if (!child?.pid) {
    return;
  }
  const pid = child.pid;
  child = null;
  if (process.platform === "win32") {
    spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(pid);
  } catch {
    // süreç zaten kapanmış olabilir
  }
}

export async function sidecarIngest(input: {
  rootPath: string;
  indexId: string;
  label?: string;
}): Promise<{ fileCount: number; chunkCount: number }> {
  const started = await fetchJson<{ jobId: string }>(
    "/ingest",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
    15_000,
  );

  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    const job = await fetchJson<SidecarJob>(`/jobs/${started.jobId}`, undefined, 8000);
    if (job.status === "ready") {
      return { fileCount: Number(job.fileCount ?? 0), chunkCount: Number(job.chunkCount ?? 0) };
    }
    if (job.status === "error") {
      throw new Error(job.error || "Python RAG indekslemesi başarısız oldu.");
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error("Python RAG indekslemesi zaman aşımına uğradı.");
}

export type SidecarHit = {
  kind: "file";
  path: string;
  startLine?: number;
  endLine?: number;
  snippet: string;
  score: number;
};

export async function sidecarRetrieve(input: {
  query: string;
  indexId: string;
  limit?: number;
}): Promise<SidecarHit[]> {
  const body = await fetchJson<{ hits?: SidecarHit[] }>(
    "/retrieve",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
    30_000,
  );
  return (body.hits ?? []).map((hit) => ({
    kind: "file" as const,
    path: hit.path,
    startLine: hit.startLine,
    endLine: hit.endLine,
    snippet: hit.snippet,
    score: hit.score,
  }));
}

export async function sidecarDelete(indexId: string): Promise<void> {
  await fetchJson(`/indexes/${encodeURIComponent(indexId)}`, { method: "DELETE" }, 8000);
}
