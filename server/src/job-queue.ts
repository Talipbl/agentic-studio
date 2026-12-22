import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { HttpError } from "./providers.ts";

export type JobStatus = "queued" | "running" | "completed" | "failed";

export type JobView = {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  priority: number;
  attempts: number;
  maxAttempts: number;
  runAfter: string;
  lockedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  result: unknown;
  error: string | null;
  createdAt: string;
};

export type JobStats = {
  queued: number;
  running: number;
  completed: number;
  failed: number;
  maxConcurrency: number;
};

type JobRow = {
  id: string;
  kind: string;
  payload_json: string;
  status: string;
  priority: number;
  attempts: number;
  max_attempts: number;
  run_after: string;
  locked_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  result_json: string | null;
  error: string | null;
  created_at: string;
};

const JOB_COLUMNS =
  "id, kind, payload_json, status, priority, attempts, max_attempts, run_after, locked_at, started_at, finished_at, result_json, error, created_at";

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toJobView(row: JobRow): JobView {
  return {
    id: row.id,
    kind: row.kind,
    payload: safeParseJson<Record<string, unknown>>(row.payload_json, {}),
    status: row.status as JobStatus,
    priority: Number(row.priority),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    runAfter: row.run_after,
    lockedAt: row.locked_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    result: row.result_json ? safeParseJson<unknown>(row.result_json, null) : null,
    error: row.error,
    createdAt: row.created_at,
  };
}

/**
 * Tek makinede aynı anda çalışabilecek en fazla adım/iş sayısını döner.
 * MAR_MAX_CONCURRENT_STEPS ortam değişkeniyle ayarlanır (varsayılan: 3, sınır: 1..16).
 */
export function getMaxConcurrentSteps(): number {
  const raw = Number(process.env.MAR_MAX_CONCURRENT_STEPS ?? "3");
  if (!Number.isFinite(raw)) return 3;
  return Math.max(1, Math.min(16, Math.floor(raw)));
}

export function enqueueJob(
  db: AppDatabase,
  input: {
    kind: string;
    payload?: Record<string, unknown>;
    priority?: number;
    maxAttempts?: number;
    delaySeconds?: number;
  },
): JobView {
  const kind = input.kind.trim();
  if (!kind) {
    throw new HttpError(400, "İş türü (kind) boş olamaz.");
  }
  const id = randomUUID();
  const priority = Number.isFinite(input.priority) ? Math.floor(input.priority!) : 0;
  const maxAttempts = Number.isFinite(input.maxAttempts)
    ? Math.max(1, Math.min(10, Math.floor(input.maxAttempts!)))
    : 3;
  const delaySec = Number.isFinite(input.delaySeconds) ? Math.max(0, Math.floor(input.delaySeconds!)) : 0;
  const payloadJson = JSON.stringify(input.payload ?? {});

  if (delaySec > 0) {
    db.prepare(
      `INSERT INTO jobs (id, kind, payload_json, status, priority, max_attempts, run_after)
       VALUES (?, ?, ?, 'queued', ?, ?, datetime('now', '+' || ? || ' seconds'))`,
    ).run(id, kind, payloadJson, priority, maxAttempts, delaySec);
  } else {
    db.prepare(
      `INSERT INTO jobs (id, kind, payload_json, status, priority, max_attempts, run_after)
       VALUES (?, ?, ?, 'queued', ?, ?, datetime('now'))`,
    ).run(id, kind, payloadJson, priority, maxAttempts);
  }

  return toJobView(db.prepare(`SELECT ${JOB_COLUMNS} FROM jobs WHERE id = ?`).get(id) as JobRow);
}

/**
 * Kuyruktan sıradaki işi atomik olarak (BEGIN IMMEDIATE + UPDATE ... RETURNING) alır.
 */
export function claimNextJob(db: AppDatabase, kinds?: string[]): JobView | null {
  db.exec("BEGIN IMMEDIATE");
  try {
    let row: JobRow | undefined;
    if (kinds && kinds.length > 0) {
      const placeholders = kinds.map(() => "?").join(", ");
      row = db
        .prepare(
          `UPDATE jobs
             SET status = 'running',
                 attempts = attempts + 1,
                 locked_at = datetime('now'),
                 started_at = COALESCE(started_at, datetime('now'))
           WHERE id = (
             SELECT id FROM jobs
             WHERE status = 'queued'
               AND run_after <= datetime('now')
               AND kind IN (${placeholders})
             ORDER BY priority DESC, created_at ASC, rowid ASC
             LIMIT 1
           )
           RETURNING ${JOB_COLUMNS}`,
        )
        .get(...kinds) as JobRow | undefined;
    } else {
      row = db
        .prepare(
          `UPDATE jobs
             SET status = 'running',
                 attempts = attempts + 1,
                 locked_at = datetime('now'),
                 started_at = COALESCE(started_at, datetime('now'))
           WHERE id = (
             SELECT id FROM jobs
             WHERE status = 'queued'
               AND run_after <= datetime('now')
             ORDER BY priority DESC, created_at ASC, rowid ASC
             LIMIT 1
           )
           RETURNING ${JOB_COLUMNS}`,
        )
        .get() as JobRow | undefined;
    }
    db.exec("COMMIT");
    return row ? toJobView(row) : null;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

export function completeJob(db: AppDatabase, id: string, result?: unknown): JobView | null {
  const resultJson = result === undefined ? null : JSON.stringify(result);
  const row = db
    .prepare(
      `UPDATE jobs
         SET status = 'completed',
             finished_at = datetime('now'),
             locked_at = NULL,
             result_json = ?,
             error = NULL
       WHERE id = ?
       RETURNING ${JOB_COLUMNS}`,
    )
    .get(resultJson, id) as JobRow | undefined;
  return row ? toJobView(row) : null;
}

/**
 * İşi başarısız olarak işaretler. Deneme hakkı kaldıysa üstel gecikmeyle yeniden kuyruğa alır.
 */
export function failJob(db: AppDatabase, id: string, errorMessage: string, retryDelaySec?: number): JobView | null {
  const existing = db.prepare(`SELECT ${JOB_COLUMNS} FROM jobs WHERE id = ?`).get(id) as JobRow | undefined;
  if (!existing) return null;

  const canRetry = existing.attempts < existing.max_attempts;
  if (canRetry) {
    const delay =
      retryDelaySec !== undefined
        ? Math.max(0, Math.floor(retryDelaySec))
        : Math.min(60, Math.pow(2, existing.attempts));
    const row = db
      .prepare(
        `UPDATE jobs
           SET status = 'queued',
               locked_at = NULL,
               error = ?,
               run_after = datetime('now', '+' || ? || ' seconds')
         WHERE id = ?
         RETURNING ${JOB_COLUMNS}`,
      )
      .get(errorMessage, delay, id) as JobRow | undefined;
    return row ? toJobView(row) : null;
  }

  const row = db
    .prepare(
      `UPDATE jobs
         SET status = 'failed',
             finished_at = datetime('now'),
             locked_at = NULL,
             error = ?
       WHERE id = ?
       RETURNING ${JOB_COLUMNS}`,
    )
    .get(errorMessage, id) as JobRow | undefined;
  return row ? toJobView(row) : null;
}

export function retryJob(db: AppDatabase, id: string): JobView | null {
  const row = db
    .prepare(
      `UPDATE jobs
         SET status = 'queued',
             attempts = 0,
             locked_at = NULL,
             finished_at = NULL,
             error = NULL,
             run_after = datetime('now')
       WHERE id = ?
       RETURNING ${JOB_COLUMNS}`,
    )
    .get(id) as JobRow | undefined;
  return row ? toJobView(row) : null;
}

/**
 * Sunucu yeniden başladığında yarıda kalan 'running' işleri kurtarır.
 */
export function recoverStaleJobs(db: AppDatabase): number {
  const res = db
    .prepare(
      `UPDATE jobs
         SET status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
             locked_at = NULL,
             finished_at = CASE WHEN attempts < max_attempts THEN NULL ELSE datetime('now') END,
             error = COALESCE(error, 'Sunucu yeniden başlatıldığı için iş kurtarıldı.')
       WHERE status = 'running'`,
    )
    .run();
  return Number(res.changes ?? 0);
}

export function getJob(db: AppDatabase, id: string): JobView | null {
  const row = db.prepare(`SELECT ${JOB_COLUMNS} FROM jobs WHERE id = ?`).get(id) as JobRow | undefined;
  return row ? toJobView(row) : null;
}

export function listJobs(
  db: AppDatabase,
  opts?: { status?: JobStatus; kind?: string; limit?: number },
): JobView[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts?.status) {
    where.push("status = ?");
    params.push(opts.status);
  }
  if (opts?.kind) {
    where.push("kind = ?");
    params.push(opts.kind);
  }
  const limit = Math.max(1, Math.min(200, opts?.limit ?? 50));
  params.push(limit);
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db
    .prepare(`SELECT ${JOB_COLUMNS} FROM jobs ${clause} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
    .all(...params) as JobRow[];
  return rows.map(toJobView);
}

export function getJobStats(db: AppDatabase): JobStats {
  const rows = db
    .prepare("SELECT status, COUNT(*) AS cnt FROM jobs GROUP BY status")
    .all() as Array<{ status: string; cnt: number }>;
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.status] = Number(r.cnt);
  return {
    queued: counts.queued ?? 0,
    running: counts.running ?? 0,
    completed: counts.completed ?? 0,
    failed: counts.failed ?? 0,
    maxConcurrency: getMaxConcurrentSteps(),
  };
}

export type JobProgressEvent = {
  jobId: string;
  phase: string;
  progress?: number;
  message?: string;
  done?: boolean;
  error?: string;
  result?: unknown;
};

type ProgressListener = (event: JobProgressEvent) => void;
const progressListeners = new Map<string, Set<ProgressListener>>();

export function emitJobProgress(event: JobProgressEvent): void {
  const set = progressListeners.get(event.jobId);
  if (!set) return;
  for (const fn of set) {
    try {
      fn(event);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeJobProgress(jobId: string, listener: ProgressListener): () => void {
  let set = progressListeners.get(jobId);
  if (!set) {
    set = new Set();
    progressListeners.set(jobId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      progressListeners.delete(jobId);
    }
  };
}

export type JobHandler = (
  job: JobView,
  report: (update: Omit<JobProgressEvent, "jobId">) => void,
) => Promise<unknown>;

export type JobRunner = {
  trigger: () => void;
  stop: () => void;
  activeCount: () => number;
  drain: () => Promise<void>;
};

export function createJobRunner(
  db: AppDatabase,
  handlers: Record<string, JobHandler>,
  opts?: { maxConcurrency?: number; pollIntervalMs?: number; retryDelaySec?: number },
): JobRunner {
  const maxConcurrency = Math.max(1, opts?.maxConcurrency ?? getMaxConcurrentSteps());
  const pollIntervalMs = opts?.pollIntervalMs ?? 2000;
  let active = 0;
  let stopped = false;
  const inflight = new Set<Promise<void>>();
  const supportedKinds = Object.keys(handlers);

  function pump(): void {
    if (stopped) return;
    while (active < maxConcurrency) {
      const job = claimNextJob(db, supportedKinds.length > 0 ? supportedKinds : undefined);
      if (!job) break;
      const handler = handlers[job.kind];
      if (!handler) {
        failJob(db, job.id, `Kayıtlı iş işleyicisi yok: ${job.kind}`, 0);
        continue;
      }
      active += 1;
      const runOne = async (): Promise<void> => {
        try {
          emitJobProgress({ jobId: job.id, phase: "running", message: "İş başlatıldı." });
          const result = await handler(job, (update) => emitJobProgress({ jobId: job.id, ...update }));
          completeJob(db, job.id, result);
          emitJobProgress({ jobId: job.id, phase: "completed", progress: 100, done: true, result });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const updated = failJob(db, job.id, msg, opts?.retryDelaySec);
          emitJobProgress({
            jobId: job.id,
            phase: updated?.status === "queued" ? "retrying" : "failed",
            done: updated?.status === "failed",
            error: msg,
          });
        } finally {
          active -= 1;
          if (!stopped) pump();
        }
      };
      const p = runOne();
      inflight.add(p);
      void p.finally(() => inflight.delete(p));
    }
  }

  const timer =
    pollIntervalMs > 0
      ? setInterval(() => {
          pump();
        }, pollIntervalMs)
      : null;
  if (timer && typeof timer.unref === "function") {
    timer.unref();
  }

  return {
    trigger: () => pump(),
    stop: () => {
      stopped = true;
      if (timer) clearInterval(timer);
    },
    activeCount: () => active,
    drain: async () => {
      while (inflight.size > 0) {
        await Promise.all(Array.from(inflight));
      }
    },
  };
}
