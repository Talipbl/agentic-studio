import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import {
  emitRecordedOtelSpan,
  getActiveTraceContext,
  getOtelStatus,
  type OtelStatus,
} from "./otel.ts";

export type LogLevel = "info" | "warn" | "error";

export type StructuredLogEntry = {
  level: LogLevel;
  event: string;
  runId?: string | null;
  stepId?: string | null;
  sessionId?: string | null;
  durationMs?: number;
  provider?: string | null;
  model?: string | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  message?: string;
  meta?: Record<string, unknown>;
};

export function logStructured(entry: StructuredLogEntry): void {
  if (process.env.MAR_SILENT_LOGS === "1") {
    return;
  }
  const payload: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level: entry.level,
    event: entry.event,
  };
  const traceCtx = getActiveTraceContext();
  if (traceCtx) {
    payload.traceId = traceCtx.traceId;
    payload.spanId = traceCtx.spanId;
  }
  if (entry.runId !== undefined && entry.runId !== null) payload.runId = entry.runId;
  if (entry.stepId !== undefined && entry.stepId !== null) payload.stepId = entry.stepId;
  if (entry.sessionId !== undefined && entry.sessionId !== null) payload.sessionId = entry.sessionId;
  if (entry.durationMs !== undefined) payload.durationMs = entry.durationMs;
  if (entry.provider !== undefined && entry.provider !== null) payload.provider = entry.provider;
  if (entry.model !== undefined && entry.model !== null) payload.model = entry.model;
  if (entry.tokensIn !== undefined && entry.tokensIn !== null) payload.tokensIn = entry.tokensIn;
  if (entry.tokensOut !== undefined && entry.tokensOut !== null) payload.tokensOut = entry.tokensOut;
  if (entry.message !== undefined) payload.message = entry.message;
  if (entry.meta !== undefined) payload.meta = entry.meta;

  const line = JSON.stringify(payload);
  if (entry.level === "error") {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

export type SpanKind = "plan" | "step" | "llm" | "tool" | "cli";
export type SpanStatus = "ok" | "error" | "stopped" | "running";

export type RunSpanRecord = {
  id: string;
  runId: string;
  parentSpanId: string | null;
  kind: SpanKind;
  name: string;
  status: SpanStatus;
  provider: string | null;
  model: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  latencyMs: number;
  error: string | null;
  createdAt: string;
};

type SpanRow = {
  id: string;
  run_id: string;
  parent_span_id: string | null;
  kind: string;
  name: string;
  status: string;
  provider: string | null;
  model: string | null;
  tokens_in: number | null;
  tokens_out: number | null;
  latency_ms: number;
  error: string | null;
  created_at: string;
};

function rowToSpan(row: SpanRow): RunSpanRecord {
  return {
    id: row.id,
    runId: row.run_id,
    parentSpanId: row.parent_span_id,
    kind: row.kind as SpanKind,
    name: row.name,
    status: row.status as SpanStatus,
    provider: row.provider,
    model: row.model,
    tokensIn: row.tokens_in,
    tokensOut: row.tokens_out,
    latencyMs: row.latency_ms,
    error: row.error,
    createdAt: row.created_at,
  };
}

export function recordSpan(
  db: AppDatabase,
  input: {
    id?: string;
    runId: string;
    parentSpanId?: string | null;
    kind: SpanKind;
    name: string;
    status: SpanStatus;
    provider?: string | null;
    model?: string | null;
    tokensIn?: number | null;
    tokensOut?: number | null;
    latencyMs: number;
    error?: string | null;
  },
): RunSpanRecord {
  const id = input.id ?? randomUUID();
  const latencyMs = Math.max(0, Math.round(input.latencyMs));
  db.prepare(
    `INSERT INTO run_spans (
       id, run_id, parent_span_id, kind, name, status,
       provider, model, tokens_in, tokens_out, latency_ms, error
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.runId,
    input.parentSpanId ?? null,
    input.kind,
    input.name,
    input.status,
    input.provider ?? null,
    input.model ?? null,
    input.tokensIn ?? null,
    input.tokensOut ?? null,
    latencyMs,
    input.error ?? null,
  );
  const row = db.prepare("SELECT * FROM run_spans WHERE id = ?").get(id) as SpanRow;
  emitRecordedOtelSpan({
    runId: input.runId,
    kind: input.kind,
    name: input.name,
    status: input.status,
    provider: input.provider,
    model: input.model,
    tokensIn: input.tokensIn,
    tokensOut: input.tokensOut,
    latencyMs,
    error: input.error,
  });
  return rowToSpan(row);
}

export function listRunSpans(db: AppDatabase, runId: string, limit = 200): RunSpanRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM run_spans
       WHERE run_id = ?
       ORDER BY created_at ASC, rowid ASC
       LIMIT ?`,
    )
    .all(runId, limit) as SpanRow[];
  return rows.map(rowToSpan);
}

export type OrchestrationRunHistoryItem = {
  runId: string;
  sessionId: string | null;
  task: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  errorSummary: string | null;
};

type RunHistoryRow = {
  run_id: string;
  session_id: string | null;
  task: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  error_summary: string | null;
};

function rowToHistory(row: RunHistoryRow): OrchestrationRunHistoryItem {
  return {
    runId: row.run_id,
    sessionId: row.session_id,
    task: row.task,
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    errorSummary: row.error_summary,
  };
}

export function upsertOrchestrationRunHistory(
  db: AppDatabase,
  input: {
    runId: string;
    sessionId?: string | null;
    task: string;
    status?: string;
  },
): void {
  db.prepare(
    `INSERT INTO orchestration_runs (run_id, session_id, task, status, started_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(run_id) DO UPDATE SET
       session_id = COALESCE(excluded.session_id, orchestration_runs.session_id),
       task = CASE WHEN excluded.task != '' THEN excluded.task ELSE orchestration_runs.task END,
       status = excluded.status`,
  ).run(input.runId, input.sessionId ?? null, input.task, input.status ?? "running");
}

export function finishOrchestrationRunHistory(
  db: AppDatabase,
  runId: string,
  status: string,
  errorSummary?: string | null,
): void {
  db.prepare(
    `UPDATE orchestration_runs
     SET status = ?,
         finished_at = datetime('now'),
         error_summary = COALESCE(?, error_summary)
     WHERE run_id = ?`,
  ).run(status, errorSummary ?? null, runId);
}

export function listOrchestrationRunHistory(
  db: AppDatabase,
  limit = 40,
): OrchestrationRunHistoryItem[] {
  const rows = db
    .prepare(
      `SELECT * FROM orchestration_runs
       ORDER BY started_at DESC, rowid DESC
       LIMIT ?`,
    )
    .all(limit) as RunHistoryRow[];
  return rows.map(rowToHistory);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export type OpsSummary = {
  activeRuns: number;
  queueDepth: number;
  otel: OtelStatus;
  sidecar: {
    reachable: boolean;
    engine: string;
    embedding: string;
  };
  last24h: {
    totalRuns: number;
    failedRuns: number;
    errorRate: number;
    p50StepLatencyMs: number;
    p95StepLatencyMs: number;
    totalSpans: number;
  };
  recentRuns: OrchestrationRunHistoryItem[];
  recentErrors: RunSpanRecord[];
};

export function buildOpsSummary(
  db: AppDatabase,
  runtime: {
    activeRuns: number;
    queueDepth: number;
    sidecar: { reachable: boolean; engine: string; embedding: string };
  },
): OpsSummary {
  const runStats = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM orchestration_runs
       WHERE started_at >= datetime('now', '-24 hours')`,
    )
    .get() as { total: number; failed: number | null };

  const totalRuns = Number(runStats?.total ?? 0);
  const failedRuns = Number(runStats?.failed ?? 0);
  const errorRate = totalRuns > 0 ? Math.round((failedRuns / totalRuns) * 1000) / 10 : 0;

  const latencyRows = db
    .prepare(
      `SELECT latency_ms FROM run_spans
       WHERE kind = 'step' AND created_at >= datetime('now', '-24 hours')
       ORDER BY latency_ms ASC`,
    )
    .all() as Array<{ latency_ms: number }>;
  const latencies = latencyRows.map((r) => Number(r.latency_ms ?? 0));

  const spanCountRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM run_spans WHERE created_at >= datetime('now', '-24 hours')`,
    )
    .get() as { cnt: number };

  const errorRows = db
    .prepare(
      `SELECT * FROM run_spans
       WHERE status = 'error'
       ORDER BY created_at DESC, rowid DESC
       LIMIT 20`,
    )
    .all() as SpanRow[];

  return {
    activeRuns: runtime.activeRuns,
    queueDepth: runtime.queueDepth,
    otel: getOtelStatus(),
    sidecar: runtime.sidecar,
    last24h: {
      totalRuns,
      failedRuns,
      errorRate,
      p50StepLatencyMs: percentile(latencies, 50),
      p95StepLatencyMs: percentile(latencies, 95),
      totalSpans: Number(spanCountRow?.cnt ?? 0),
    },
    recentRuns: listOrchestrationRunHistory(db, 30),
    recentErrors: errorRows.map(rowToSpan),
  };
}
