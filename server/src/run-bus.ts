import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { createNotification } from "./notifications.ts";
import {
  cancelOrchestrationRun,
  getActiveRunTelemetry,
  type ExistingGridAgent,
  type OrchestrationEvent,
  type OrchestratorPlan,
  type PriorStepContext,
} from "./orchestrator.ts";
import {
  executeOrchestrationGraph,
  resumeInterruptedOrchestration,
} from "./graphs/orchestrator-graph.ts";
import { getPersistedOrchestrationRun } from "./graphs/hitl-store.ts";
import type { StepTelemetry } from "./supervisor.ts";
import {
  finishOrchestrationRunHistory,
  logStructured,
  upsertOrchestrationRunHistory,
} from "./telemetry.ts";

export type SequencedOrchestrationEvent = {
  seq: number;
  event: OrchestrationEvent;
  timestamp: number;
};

export type DetachedRunStatus = "running" | "completed" | "failed" | "stopped";

export type DetachedRunRecord = {
  runId: string;
  studioSessionId: string | null;
  task: string;
  status: DetachedRunStatus;
  startedAt: number;
  finishedAt: number | null;
  lastSeq: number;
  events: SequencedOrchestrationEvent[];
  controller: AbortController;
  subscribers: Set<(entry: SequencedOrchestrationEvent) => void>;
  doneResolvers: Set<() => void>;
};

export type DetachedRunSummary = {
  runId: string;
  studioSessionId: string | null;
  task: string;
  status: DetachedRunStatus;
  startedAt: number;
  finishedAt: number | null;
  lastSeq: number;
  steps: StepTelemetry[];
};

const RUN_RETENTION_MS = 30 * 60_000;
const MAX_BUFFERED_EVENTS = 12_000;

const runsById = new Map<string, DetachedRunRecord>();
const latestRunIdBySession = new Map<string, string>();

function pruneExpiredRuns(): void {
  const cutoff = Date.now() - RUN_RETENTION_MS;
  for (const [runId, rec] of runsById.entries()) {
    if (rec.status !== "running" && rec.finishedAt !== null && rec.finishedAt < cutoff) {
      runsById.delete(runId);
      if (rec.studioSessionId && latestRunIdBySession.get(rec.studioSessionId) === runId) {
        latestRunIdBySession.delete(rec.studioSessionId);
      }
    }
  }
}

function appendEvent(rec: DetachedRunRecord, event: OrchestrationEvent): SequencedOrchestrationEvent {
  rec.lastSeq += 1;
  const entry: SequencedOrchestrationEvent = {
    seq: rec.lastSeq,
    event,
    timestamp: Date.now(),
  };

  // Çok uzun akışlarda belleği korumak için yalnızca ardışık step_delta olaylarını sıkıştır;
  // plan_ready / step_start / subagent_spawned / step_done gibi kritik olayları asla silme.
  const prev = rec.events[rec.events.length - 1];
  if (
    rec.events.length >= MAX_BUFFERED_EVENTS &&
    prev &&
    prev.event.type === "step_delta" &&
    event.type === "step_delta" &&
    prev.event.stepIndex === event.stepIndex
  ) {
    prev.event = {
      type: "step_delta",
      stepIndex: event.stepIndex,
      text: `${prev.event.text}${event.text}`,
    };
    prev.seq = entry.seq;
    prev.timestamp = entry.timestamp;
  } else {
    rec.events.push(entry);
  }

  for (const sub of rec.subscribers) {
    try {
      sub(entry);
    } catch {
      // kopan dinleyici arka plan akışını etkilemesin
    }
  }
  return entry;
}

function finalizeRecord(rec: DetachedRunRecord, status: DetachedRunStatus): void {
  if (rec.status !== "running") return;
  rec.status = status;
  rec.finishedAt = Date.now();
  for (const resolve of rec.doneResolvers) {
    try {
      resolve();
    } catch {
      // yoksay
    }
  }
  rec.doneResolvers.clear();
  rec.subscribers.clear();
}

export function startDetachedOrchestration(
  db: AppDatabase,
  input: {
    studioSessionId?: string | null;
    task?: string;
    plan?: OrchestratorPlan | null;
    planFactory?: () => Promise<{ plan: OrchestratorPlan; interventionNote?: string | null }>;
    planningPhase?: "planning" | "intervening";
    planningMessage?: string;
    workspaceDir: string;
    projectId?: string | null;
    ragEnabled?: boolean;
    ragIndexId?: string | null;
    priorSteps?: PriorStepContext[];
    existingAgents?: ExistingGridAgent[];
    interventionNote?: string | null;
    notifyOnDone?: boolean;
  },
): DetachedRunRecord {
  pruneExpiredRuns();

  const runId = randomUUID();
  const studioSessionId = input.studioSessionId?.trim() || null;
  const controller = new AbortController();
  const initialTask = input.plan?.task ?? input.task ?? "";

  const rec: DetachedRunRecord = {
    runId,
    studioSessionId,
    task: initialTask,
    status: "running",
    startedAt: Date.now(),
    finishedAt: null,
    lastSeq: 0,
    events: [],
    controller,
    subscribers: new Set(),
    doneResolvers: new Set(),
  };

  runsById.set(runId, rec);
  if (studioSessionId) {
    latestRunIdBySession.set(studioSessionId, runId);
  }
  try {
    upsertOrchestrationRunHistory(db, {
      runId,
      sessionId: studioSessionId,
      task: initialTask,
      status: "running",
    });
  } catch {
    // geçmiş tablosu yazılamasa bile akış sürer
  }
  logStructured({
    level: "info",
    event: "orchestration_run_started",
    runId,
    sessionId: studioSessionId,
  });

  // SSE açılır açılmaz istemciye anında run_started (+ planlama gerekiyorsa manager_planning) gönder
  appendEvent(rec, { type: "run_started", runId });
  if (!input.plan && input.planFactory) {
    appendEvent(rec, {
      type: "manager_planning",
      phase: input.planningPhase ?? "planning",
      message:
        input.planningMessage ??
        "Yönetici Ajan görevi analiz ediyor, uygun ajan ve oturumları seçiyor...",
    });
  }

  void (async () => {
    let terminalStatus: DetachedRunStatus = "completed";
    let errorSummary: string | null = null;
    let sawTerminalEvent = false;
    try {
      let resolvedPlan = input.plan ?? null;
      let resolvedInterventionNote = input.interventionNote ?? null;

      if (!resolvedPlan) {
        if (!input.planFactory) {
          throw new Error("Yürütülecek plan veya planlayıcı sağlanmadı.");
        }
        const planned = await input.planFactory();
        if (controller.signal.aborted) {
          terminalStatus = "stopped";
          appendEvent(rec, {
            type: "orchestration_done",
            status: "stopped",
            finalOutput: "Planlama kullanıcı tarafından durduruldu.",
            finalStepName: "Yönetici Ajan",
          });
          return;
        }
        resolvedPlan = planned.plan;
        if (planned.interventionNote !== undefined) {
          resolvedInterventionNote = planned.interventionNote;
        }
        rec.task = resolvedPlan.task;
        try {
          upsertOrchestrationRunHistory(db, {
            runId,
            sessionId: studioSessionId,
            task: resolvedPlan.task,
            status: "running",
          });
        } catch {
          // yoksay
        }
      }

      await executeOrchestrationGraph(
        db,
        {
          runId,
          studioSessionId,
          plan: resolvedPlan,
          workspaceDir: input.workspaceDir,
          projectId: input.projectId,
          ragEnabled: input.ragEnabled,
          ragIndexId: input.ragIndexId,
          priorSteps: input.priorSteps,
          existingAgents: input.existingAgents,
          interventionNote: resolvedInterventionNote,
          signal: controller.signal,
        },
        async (event) => {
          // run_started zaten 0. ms'de gönderildi; tekrarlama
          if (event.type === "run_started") {
            return;
          }
          if (event.type === "orchestration_done") {
            sawTerminalEvent = true;
            terminalStatus = event.status;
            if (input.notifyOnDone !== false) {
              try {
                createNotification(db, {
                  kind: event.status === "failed" ? "error" : "task_done",
                  title:
                    event.status === "completed"
                      ? `Görev bitti: ${resolvedPlan.task.slice(0, 72)}`
                      : `Görev sonlandı (${event.status}): ${resolvedPlan.task.slice(0, 60)}`,
                  body: event.finalOutput
                    ? event.finalOutput.slice(0, 140)
                    : `Durum: ${event.status}`,
                  sourceType: "orchestrator",
                  sourceId: runId,
                });
              } catch {
                // bildirim yazılamasa bile akış tamamlanır
              }
            }
          }
          appendEvent(rec, event);
        },
      );
      if (!sawTerminalEvent) {
        terminalStatus = controller.signal.aborted ? "stopped" : "completed";
        appendEvent(rec, {
          type: "orchestration_done",
          status: terminalStatus,
          finalOutput: controller.signal.aborted ? "Akış durduruldu." : "",
        });
      }
    } catch (error) {
      terminalStatus = controller.signal.aborted ? "stopped" : "failed";
      const message = error instanceof Error ? error.message : "Orkestrasyon akışı hata verdi.";
      errorSummary = message;
      logStructured({
        level: "error",
        event: "orchestration_run_failed",
        runId,
        sessionId: studioSessionId,
        message,
      });
      if (!sawTerminalEvent) {
        appendEvent(rec, {
          type: "orchestration_done",
          status: terminalStatus,
          finalOutput: message,
          finalStepName: "Yönetici Ajan",
        });
      }
    } finally {
      finalizeRecord(rec, terminalStatus);
      try {
        finishOrchestrationRunHistory(db, runId, terminalStatus, errorSummary);
      } catch {
        // yoksay
      }
      logStructured({
        level: terminalStatus === "failed" ? "error" : "info",
        event: "orchestration_run_finished",
        runId,
        sessionId: studioSessionId,
        durationMs: Date.now() - rec.startedAt,
        meta: { status: terminalStatus },
      });
    }
  })();

  return rec;
}

/**
 * Sunucu yeniden başlatıldıktan veya bağlantı koptuktan sonra SQLite checkpoint'te
 * `interrupted` olarak bekleyen bir LangGraph orkestrasyonunu detached run olarak devam ettirir.
 */
export function startDetachedOrchestrationResume(
  db: AppDatabase,
  runId: string,
  options: { approved: boolean; notifyOnDone?: boolean },
): DetachedRunRecord | null {
  pruneExpiredRuns();
  const persisted = getPersistedOrchestrationRun(db, runId);
  if (!persisted || persisted.status !== "interrupted") {
    return null;
  }

  const controller = new AbortController();
  const rec: DetachedRunRecord = {
    runId,
    studioSessionId: persisted.studioSessionId,
    task: persisted.plan.task,
    status: "running",
    startedAt: Date.now(),
    finishedAt: null,
    lastSeq: 0,
    events: [],
    controller,
    subscribers: new Set(),
    doneResolvers: new Set(),
  };

  runsById.set(runId, rec);
  if (persisted.studioSessionId) {
    latestRunIdBySession.set(persisted.studioSessionId, runId);
  }
  try {
    upsertOrchestrationRunHistory(db, {
      runId,
      sessionId: persisted.studioSessionId,
      task: persisted.plan.task,
      status: "running",
    });
  } catch {
    // yoksay
  }

  appendEvent(rec, { type: "run_started", runId });

  void (async () => {
    let terminalStatus: DetachedRunStatus = "completed";
    let sawTerminalEvent = false;
    try {
      await resumeInterruptedOrchestration(
        db,
        runId,
        {
          approved: options.approved,
          signal: controller.signal,
        },
        async (event) => {
          if (event.type === "run_started") {
            return;
          }
          if (event.type === "orchestration_done") {
            sawTerminalEvent = true;
            terminalStatus = event.status;
            if (options.notifyOnDone !== false) {
              try {
                createNotification(db, {
                  kind: event.status === "failed" ? "error" : "task_done",
                  title:
                    event.status === "completed"
                      ? `Görev bitti: ${persisted.plan.task.slice(0, 72)}`
                      : `Görev sonlandı (${event.status}): ${persisted.plan.task.slice(0, 60)}`,
                  body: event.finalOutput
                    ? event.finalOutput.slice(0, 140)
                    : `Durum: ${event.status}`,
                  sourceType: "orchestrator",
                  sourceId: runId,
                });
              } catch {
                // bildirim yazılamasa bile akış tamamlanır
              }
            }
          }
          appendEvent(rec, event);
        },
      );
      if (!sawTerminalEvent) {
        terminalStatus = controller.signal.aborted ? "stopped" : "completed";
        appendEvent(rec, {
          type: "orchestration_done",
          status: terminalStatus,
          finalOutput: controller.signal.aborted ? "Akış durduruldu." : "",
        });
      }
    } catch (error) {
      terminalStatus = controller.signal.aborted ? "stopped" : "failed";
      const message = error instanceof Error ? error.message : "Orkestrasyon devam ettirilirken hata verdi.";
      logStructured({
        level: "error",
        event: "orchestration_resume_failed",
        runId,
        sessionId: persisted.studioSessionId,
        message,
      });
      if (!sawTerminalEvent) {
        appendEvent(rec, {
          type: "orchestration_done",
          status: terminalStatus,
          finalOutput: message,
          finalStepName: "Yönetici Ajan",
        });
      }
    } finally {
      finalizeRecord(rec, terminalStatus);
      try {
        finishOrchestrationRunHistory(db, runId, terminalStatus);
      } catch {
        // yoksay
      }
    }
  })();

  return rec;
}

export function cancelDetachedRun(runId: string): boolean {
  const rec = runsById.get(runId);
  const cancelledInOrch = cancelOrchestrationRun(runId);
  if (rec && rec.status === "running") {
    rec.controller.abort("user_stop");
    return true;
  }
  return cancelledInOrch;
}

export function getDetachedRunRecord(runId: string): DetachedRunRecord | null {
  return runsById.get(runId) ?? null;
}

export function listActiveDetachedRuns(): DetachedRunSummary[] {
  pruneExpiredRuns();
  const active: DetachedRunSummary[] = [];
  for (const rec of runsById.values()) {
    if (rec.status === "running") {
      active.push(toRunSummary(rec));
    }
  }
  return active;
}

export function getLatestSessionRunRecord(studioSessionId: string): DetachedRunRecord | null {
  const runId = latestRunIdBySession.get(studioSessionId);
  if (!runId) return null;
  return runsById.get(runId) ?? null;
}

export function toRunSummary(rec: DetachedRunRecord): DetachedRunSummary {
  return {
    runId: rec.runId,
    studioSessionId: rec.studioSessionId,
    task: rec.task,
    status: rec.status,
    startedAt: rec.startedAt,
    finishedAt: rec.finishedAt,
    lastSeq: rec.lastSeq,
    steps: getActiveRunTelemetry(rec.runId) ?? [],
  };
}

export function subscribeToDetachedRun(
  rec: DetachedRunRecord,
  afterSeq: number,
  onEntry: (entry: SequencedOrchestrationEvent) => void,
): {
  unsubscribe: () => void;
  done: Promise<void>;
} {
  let highestDelivered = Math.max(0, afterSeq);

  const deliver = (entry: SequencedOrchestrationEvent) => {
    if (entry.seq <= highestDelivered) return;
    highestDelivered = entry.seq;
    onEntry(entry);
  };

  // 1) Önce eksik kalan olayları sırayla oynat
  for (const entry of rec.events) {
    if (entry.seq > highestDelivered) {
      deliver(entry);
    }
  }

  // 2) Çalışma zaten bittiyse anında tamamlanmış promise dön
  if (rec.status !== "running") {
    return {
      unsubscribe: () => {},
      done: Promise.resolve(),
    };
  }

  // 3) Canlı akışa abone ol
  rec.subscribers.add(deliver);
  let settled = false;
  let resolveDone: (() => void) | null = null;
  const done = new Promise<void>((resolve) => {
    resolveDone = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    rec.doneResolvers.add(resolveDone);
  });

  const unsubscribe = () => {
    rec.subscribers.delete(deliver);
    if (resolveDone) {
      rec.doneResolvers.delete(resolveDone);
      resolveDone();
    }
  };

  return { unsubscribe, done };
}
