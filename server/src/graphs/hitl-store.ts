import type { PendingApprovalView } from "../approvals.ts";
import type { AppDatabase } from "../db.ts";
import type {
  ExistingGridAgent,
  ManagerAction,
  OrchestratorPlan,
  PriorStepContext,
} from "../orchestrator.ts";

export type PersistedOrchestrationRunStatus =
  | "running"
  | "interrupted"
  | "completed"
  | "failed"
  | "stopped";

export type ManagerActionInterruptPayload = {
  kind: "manager_action_approval";
  approvalId: string;
  runId: string;
  actionIndex: number;
  action: ManagerAction;
  summary: string;
  args: Record<string, unknown>;
};

export type PersistedOrchestrationRun = {
  runId: string;
  studioSessionId: string | null;
  plan: OrchestratorPlan;
  workspaceDir: string;
  projectId: string | null;
  ragEnabled: boolean | undefined;
  ragIndexId: string | null;
  priorSteps: PriorStepContext[] | undefined;
  existingAgents: ExistingGridAgent[] | undefined;
  interventionNote: string | null;
  status: PersistedOrchestrationRunStatus;
  pendingApprovalId: string | null;
  pendingApproval: ManagerActionInterruptPayload | null;
  createdAt: string;
  updatedAt: string;
};

type RunRow = {
  run_id: string;
  studio_session_id: string | null;
  plan_json: string;
  workspace_dir: string;
  project_id: string | null;
  rag_enabled: number | null;
  rag_index_id: string | null;
  prior_steps_json: string | null;
  existing_agents_json: string | null;
  intervention_note: string | null;
  status: PersistedOrchestrationRunStatus;
  pending_approval_id: string | null;
  pending_approval_json: string | null;
  created_at: string;
  updated_at: string;
};

function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function rowToPersistedRun(row: RunRow): PersistedOrchestrationRun | null {
  const plan = safeParseJson<OrchestratorPlan>(row.plan_json);
  if (!plan) return null;
  return {
    runId: row.run_id,
    studioSessionId: row.studio_session_id,
    plan,
    workspaceDir: row.workspace_dir,
    projectId: row.project_id,
    ragEnabled: row.rag_enabled === null ? undefined : row.rag_enabled === 1,
    ragIndexId: row.rag_index_id,
    priorSteps: safeParseJson<PriorStepContext[]>(row.prior_steps_json) ?? undefined,
    existingAgents: safeParseJson<ExistingGridAgent[]>(row.existing_agents_json) ?? undefined,
    interventionNote: row.intervention_note,
    status: row.status,
    pendingApprovalId: row.pending_approval_id,
    pendingApproval: safeParseJson<ManagerActionInterruptPayload>(row.pending_approval_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function upsertOrchestrationRunRecord(
  db: AppDatabase,
  input: {
    runId: string;
    studioSessionId?: string | null;
    plan: OrchestratorPlan;
    workspaceDir: string;
    projectId?: string | null;
    ragEnabled?: boolean;
    ragIndexId?: string | null;
    priorSteps?: PriorStepContext[];
    existingAgents?: ExistingGridAgent[];
    interventionNote?: string | null;
  },
): void {
  db.prepare(
    `INSERT INTO lg_orchestration_runs (
       run_id, studio_session_id, plan_json, workspace_dir, project_id,
       rag_enabled, rag_index_id, prior_steps_json, existing_agents_json,
       intervention_note, status, pending_approval_id, pending_approval_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', NULL, NULL)
     ON CONFLICT(run_id) DO UPDATE SET
       status = 'running',
       updated_at = datetime('now')`,
  ).run(
    input.runId,
    input.studioSessionId ?? null,
    JSON.stringify(input.plan),
    input.workspaceDir,
    input.projectId ?? null,
    input.ragEnabled === undefined ? null : input.ragEnabled ? 1 : 0,
    input.ragIndexId ?? null,
    input.priorSteps ? JSON.stringify(input.priorSteps) : null,
    input.existingAgents ? JSON.stringify(input.existingAgents) : null,
    input.interventionNote ?? null,
  );
}

export function markOrchestrationRunInterrupted(
  db: AppDatabase,
  runId: string,
  payload: ManagerActionInterruptPayload,
): void {
  db.prepare(
    `UPDATE lg_orchestration_runs
     SET status = 'interrupted',
         pending_approval_id = ?,
         pending_approval_json = ?,
         updated_at = datetime('now')
     WHERE run_id = ?`,
  ).run(payload.approvalId, JSON.stringify(payload), runId);
}

export function clearOrchestrationRunInterrupt(db: AppDatabase, runId: string): void {
  db.prepare(
    `UPDATE lg_orchestration_runs
     SET status = 'running',
         pending_approval_id = NULL,
         pending_approval_json = NULL,
         updated_at = datetime('now')
     WHERE run_id = ?`,
  ).run(runId);
}

export function markOrchestrationRunTerminal(
  db: AppDatabase,
  runId: string,
  status: "completed" | "failed" | "stopped",
): void {
  db.prepare(
    `UPDATE lg_orchestration_runs
     SET status = ?,
         pending_approval_id = NULL,
         pending_approval_json = NULL,
         updated_at = datetime('now')
     WHERE run_id = ?`,
  ).run(status, runId);
}

export function getPersistedOrchestrationRun(
  db: AppDatabase,
  runId: string,
): PersistedOrchestrationRun | null {
  const row = db
    .prepare("SELECT * FROM lg_orchestration_runs WHERE run_id = ?")
    .get(runId) as RunRow | undefined;
  return row ? rowToPersistedRun(row) : null;
}

export function findInterruptedRunByApprovalId(
  db: AppDatabase,
  approvalId: string,
): PersistedOrchestrationRun | null {
  const row = db
    .prepare(
      `SELECT * FROM lg_orchestration_runs
       WHERE pending_approval_id = ? AND status = 'interrupted'
       LIMIT 1`,
    )
    .get(approvalId) as RunRow | undefined;
  return row ? rowToPersistedRun(row) : null;
}

export function listInterruptedOrchestrationRuns(
  db: AppDatabase,
  limit = 30,
): PersistedOrchestrationRun[] {
  const rows = db
    .prepare(
      `SELECT * FROM lg_orchestration_runs
       WHERE status = 'interrupted'
       ORDER BY updated_at DESC
       LIMIT ?`,
    )
    .all(limit) as RunRow[];
  return rows
    .map(rowToPersistedRun)
    .filter((item): item is PersistedOrchestrationRun => item !== null);
}

export function listPersistedPendingApprovals(db: AppDatabase): PendingApprovalView[] {
  const interrupted = listInterruptedOrchestrationRuns(db, 100);
  const views: PendingApprovalView[] = [];
  for (const run of interrupted) {
    if (!run.pendingApproval) continue;
    views.push({
      id: run.pendingApproval.approvalId,
      chatId: run.plan.planId,
      toolName: run.pendingApproval.action.type,
      args: run.pendingApproval.args,
      summary: run.pendingApproval.summary,
      createdAt: run.updatedAt,
    });
  }
  return views;
}

/**
 * Sunucu yeniden başlatıldığında önceki oturumda `running` kalan orkestrasyonları
 * `interrupted` durumuna çeker; böylece son checkpoint'ten devam ettirilebilirler.
 */
export function recoverStaleRunningOrchestrationRuns(db: AppDatabase): string[] {
  const rows = db
    .prepare("SELECT run_id FROM lg_orchestration_runs WHERE status = 'running'")
    .all() as Array<{ run_id: string }>;
  if (rows.length === 0) {
    return [];
  }
  db.prepare(
    `UPDATE lg_orchestration_runs
     SET status = 'interrupted',
         updated_at = datetime('now')
     WHERE status = 'running'`,
  ).run();
  db.prepare(
    `UPDATE orchestration_runs
     SET status = 'interrupted',
         error_summary = COALESCE(error_summary, 'Sunucu yeniden başlatıldığı için kesildi')
     WHERE status = 'running'`,
  ).run();
  return rows.map((r) => r.run_id);
}
