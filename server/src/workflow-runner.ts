import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import type {
  FallbackModel,
  WorkflowMode,
  WorkflowStep,
  WorkflowView,
} from "./workflows.ts";

export type WorkflowRunStatus = "running" | "completed" | "failed" | "cancelled";
export type WorkflowStepRunStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export type WorkflowRunEvent =
  | {
      type: "run_start";
      runId: string;
      workflowId: string;
      workflowName: string;
      mode: WorkflowMode;
      steps: Array<{
        stepIndex: number;
        stepName: string;
        targetType: string;
        targetLabel: string;
      }>;
    }
  | { type: "step_start"; runId: string; stepIndex: number; stepName: string; targetLabel: string }
  | { type: "step_delta"; runId: string; stepIndex: number; text: string }
  | { type: "step_done"; runId: string; stepIndex: number; output: string }
  | { type: "step_error"; runId: string; stepIndex: number; message: string }
  | {
      type: "run_done";
      runId: string;
      status: WorkflowRunStatus;
      finalOutput: string;
      error?: string;
    };

export type RunOptions = {
  input: string;
  workspaceDir: string;
  signal: AbortSignal;
  fallbackModel: FallbackModel;
};

export type WorkflowRunSummary = {
  id: string;
  workflowId: string | null;
  workflowName: string;
  mode: WorkflowMode;
  input: string;
  workspaceDir: string;
  status: WorkflowRunStatus;
  finalOutput: string;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
};

export type WorkflowRunStepView = {
  id: string;
  runId: string;
  stepIndex: number;
  stepName: string;
  targetType: string;
  targetLabel: string;
  prompt: string;
  output: string;
  status: WorkflowStepRunStatus;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};

export type WorkflowRunDetail = {
  run: WorkflowRunSummary;
  steps: WorkflowRunStepView[];
};

type RunRow = {
  id: string;
  workflow_id: string | null;
  workflow_name: string;
  mode: WorkflowMode;
  input: string;
  workspace_dir: string;
  status: WorkflowRunStatus;
  final_output: string;
  error: string | null;
  started_at: string;
  finished_at: string | null;
};

type RunStepRow = {
  id: string;
  run_id: string;
  step_index: number;
  step_name: string;
  target_type: string;
  target_label: string;
  prompt: string;
  output: string;
  status: WorkflowStepRunStatus;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
};

const activeRuns = new Map<string, AbortController>();

export function bindRunController(
  runId: string,
  externalSignal: AbortSignal,
): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  activeRuns.set(runId, controller);

  const onExternalAbort = () => controller.abort();
  if (externalSignal.aborted) {
    controller.abort();
  } else {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      externalSignal.removeEventListener("abort", onExternalAbort);
      activeRuns.delete(runId);
    },
  };
}

export function cancelWorkflowRun(db: AppDatabase, runId: string): boolean {
  const controller = activeRuns.get(runId);
  if (controller) {
    controller.abort();
    markRemainingStepsCancelled(db, runId);
    markRunFinished(db, runId, "cancelled", "", "Akış kullanıcı tarafından iptal edildi.");
    return true;
  }
  const existing = db
    .prepare("SELECT status FROM workflow_runs WHERE id = ?")
    .get(runId) as { status: string } | undefined;
  if (!existing) {
    return false;
  }
  if (existing.status === "running") {
    markRemainingStepsCancelled(db, runId);
    markRunFinished(db, runId, "cancelled", "", "Akış kullanıcı tarafından iptal edildi.");
  }
  return true;
}

function toRunSummary(row: RunRow): WorkflowRunSummary {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    workflowName: row.workflow_name,
    mode: row.mode,
    input: row.input,
    workspaceDir: row.workspace_dir,
    status: row.status,
    finalOutput: row.final_output,
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function toRunStep(row: RunStepRow): WorkflowRunStepView {
  return {
    id: row.id,
    runId: row.run_id,
    stepIndex: row.step_index,
    stepName: row.step_name,
    targetType: row.target_type,
    targetLabel: row.target_label,
    prompt: row.prompt,
    output: row.output,
    status: row.status,
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export function listWorkflowRuns(db: AppDatabase, limit = 30): WorkflowRunSummary[] {
  const rows = db
    .prepare(
      `SELECT id, workflow_id, workflow_name, mode, input, workspace_dir, status, final_output, error, started_at, finished_at
       FROM workflow_runs ORDER BY started_at DESC, rowid DESC LIMIT ?`,
    )
    .all(limit) as RunRow[];
  return rows.map(toRunSummary);
}

export function getWorkflowRun(db: AppDatabase, runId: string): WorkflowRunDetail | null {
  const runRow = db
    .prepare(
      `SELECT id, workflow_id, workflow_name, mode, input, workspace_dir, status, final_output, error, started_at, finished_at
       FROM workflow_runs WHERE id = ?`,
    )
    .get(runId) as RunRow | undefined;
  if (!runRow) {
    return null;
  }
  const stepRows = db
    .prepare(
      `SELECT id, run_id, step_index, step_name, target_type, target_label, prompt, output, status, error, started_at, finished_at
       FROM workflow_run_steps WHERE run_id = ? ORDER BY step_index ASC`,
    )
    .all(runId) as RunStepRow[];
  return {
    run: toRunSummary(runRow),
    steps: stepRows.map(toRunStep),
  };
}

export function createRunRecord(
  db: AppDatabase,
  workflow: WorkflowView,
  input: string,
  workspaceDir: string,
  plannedSteps: Array<{ stepName: string; targetType: string; targetLabel: string }>,
): { runId: string; stepIds: string[] } {
  const runId = randomUUID();
  db.prepare(
    `INSERT INTO workflow_runs (id, workflow_id, workflow_name, mode, input, workspace_dir, status)
     VALUES (?, ?, ?, ?, ?, ?, 'running')`,
  ).run(runId, workflow.id, workflow.name, workflow.mode, input, workspaceDir);

  const insertStep = db.prepare(
    `INSERT INTO workflow_run_steps (id, run_id, step_index, step_name, target_type, target_label, status)
     VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
  );

  const stepIds: string[] = [];
  plannedSteps.forEach((step, index) => {
    const stepId = randomUUID();
    stepIds.push(stepId);
    insertStep.run(stepId, runId, index, step.stepName, step.targetType, step.targetLabel);
  });

  return { runId, stepIds };
}

export function markStepRunning(db: AppDatabase, stepId: string, prompt: string): void {
  db.prepare(
    `UPDATE workflow_run_steps
     SET status = 'running', prompt = ?, started_at = datetime('now')
     WHERE id = ?`,
  ).run(prompt, stepId);
}

export function markStepFinished(
  db: AppDatabase,
  stepId: string,
  status: WorkflowStepRunStatus,
  output: string,
  error: string | null = null,
): void {
  db.prepare(
    `UPDATE workflow_run_steps
     SET status = ?, output = ?, error = ?, finished_at = datetime('now')
     WHERE id = ?`,
  ).run(status, output, error, stepId);
}

export function markRemainingStepsCancelled(db: AppDatabase, runId: string): void {
  db.prepare(
    `UPDATE workflow_run_steps
     SET status = 'cancelled', finished_at = datetime('now')
     WHERE run_id = ? AND status IN ('pending', 'running')`,
  ).run(runId);
}

export function markRunFinished(
  db: AppDatabase,
  runId: string,
  status: WorkflowRunStatus,
  finalOutput: string,
  error: string | null = null,
): void {
  db.prepare(
    `UPDATE workflow_runs
     SET status = ?, final_output = ?, error = ?, finished_at = datetime('now')
     WHERE id = ?`,
  ).run(status, finalOutput, error, runId);
}

export function buildSequentialPrompt(
  originalInput: string,
  step: WorkflowStep,
  previousOutputs: Array<{ name: string; output: string }>,
  groundingText = "",
): string {
  const parts: string[] = [`Ana görev:\n${originalInput}`];
  if (groundingText.trim()) {
    parts.push(groundingText.trim());
  }
  if (previousOutputs.length > 0) {
    const prev = previousOutputs
      .map((item, idx) => `### Adım ${idx + 1}: ${item.name}\n${item.output}`)
      .join("\n\n");
    parts.push(`Önceki adımların çıktıları:\n${prev}`);
  }
  if (step.instruction) {
    parts.push(`Bu adımdaki görevin (${step.name}):\n${step.instruction}`);
  }
  return parts.join("\n\n---\n\n");
}

export function extractDelegatedTasks(
  managerOutput: string,
  specialists: WorkflowStep[],
  originalInput: string,
): Map<string, string> {
  const result = new Map<string, string>();
  const jsonMatch = managerOutput.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as {
        tasks?: Array<{ specialist?: unknown; prompt?: unknown }>;
      };
      if (Array.isArray(parsed.tasks)) {
        for (const item of parsed.tasks) {
          const specName = typeof item.specialist === "string" ? item.specialist.trim().toLowerCase() : "";
          const taskPrompt = typeof item.prompt === "string" ? item.prompt.trim() : "";
          if (!specName || !taskPrompt) {
            continue;
          }
          const matched = specialists.find(
            (s) => s.name.toLowerCase() === specName || s.name.toLowerCase().includes(specName),
          );
          if (matched && !result.has(matched.id)) {
            result.set(matched.id, taskPrompt);
          }
        }
      }
    } catch {
      // Düz metin yedeğine düş.
    }
  }

  for (const spec of specialists) {
    if (!result.has(spec.id)) {
      result.set(
        spec.id,
        [
          `Ana görev:\n${originalInput}`,
          `Yöneticinin görev planı:\n${managerOutput}`,
          `Uzmanlık alanın (${spec.name}):\n${spec.instruction || "Kendi uzmanlık alanından katkı ver."}`,
        ].join("\n\n---\n\n"),
      );
    }
  }

  return result;
}
