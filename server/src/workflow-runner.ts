import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import {
  describeStepTarget,
  executeStepTarget,
  type FallbackModel,
  type WorkflowMode,
  type WorkflowStep,
  type WorkflowView,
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

function buildSequentialPrompt(
  originalInput: string,
  step: WorkflowStep,
  previousOutputs: Array<{ name: string; output: string }>,
): string {
  const parts: string[] = [`Ana görev:\n${originalInput}`];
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

export async function runSequentialWorkflow(
  db: AppDatabase,
  workflow: WorkflowView,
  options: RunOptions,
  onEvent: (event: WorkflowRunEvent) => Promise<void>,
): Promise<string> {
  const planned = workflow.steps.map((step) => ({
    stepName: step.name,
    targetType: step.targetType,
    targetLabel: describeStepTarget(db, step),
  }));

  const { runId, stepIds } = createRunRecord(
    db,
    workflow,
    options.input,
    options.workspaceDir,
    planned,
  );

  await onEvent({
    type: "run_start",
    runId,
    workflowId: workflow.id,
    workflowName: workflow.name,
    mode: workflow.mode,
    steps: planned.map((item, stepIndex) => ({ stepIndex, ...item })),
  });

  const previousOutputs: Array<{ name: string; output: string }> = [];

  for (let i = 0; i < workflow.steps.length; i++) {
    if (options.signal.aborted) {
      markRemainingStepsCancelled(db, runId);
      const partial = previousOutputs[previousOutputs.length - 1]?.output ?? "";
      markRunFinished(db, runId, "cancelled", partial, "Akış kullanıcı tarafından iptal edildi.");
      await onEvent({
        type: "run_done",
        runId,
        status: "cancelled",
        finalOutput: partial,
        error: "Akış kullanıcı tarafından iptal edildi.",
      });
      return runId;
    }

    const step = workflow.steps[i];
    const stepId = stepIds[i];
    const targetLabel = planned[i].targetLabel;
    const prompt = buildSequentialPrompt(options.input, step, previousOutputs);

    markStepRunning(db, stepId, prompt);
    await onEvent({
      type: "step_start",
      runId,
      stepIndex: i,
      stepName: step.name,
      targetLabel,
    });

    let partialOutput = "";
    try {
      const output = await executeStepTarget(
        db,
        step,
        prompt,
        options.workspaceDir,
        options.signal,
        options.fallbackModel,
        async (text) => {
          partialOutput += text;
          await onEvent({ type: "step_delta", runId, stepIndex: i, text });
        },
      );

      if (options.signal.aborted) {
        markStepFinished(db, stepId, "cancelled", partialOutput, "İptal edildi.");
        markRemainingStepsCancelled(db, runId);
        markRunFinished(db, runId, "cancelled", partialOutput, "Akış kullanıcı tarafından iptal edildi.");
        await onEvent({
          type: "run_done",
          runId,
          status: "cancelled",
          finalOutput: partialOutput,
          error: "Akış kullanıcı tarafından iptal edildi.",
        });
        return runId;
      }

      markStepFinished(db, stepId, "completed", output);
      previousOutputs.push({ name: step.name, output });
      await onEvent({ type: "step_done", runId, stepIndex: i, output });
    } catch (error) {
      if (options.signal.aborted) {
        markStepFinished(db, stepId, "cancelled", partialOutput, "İptal edildi.");
        markRemainingStepsCancelled(db, runId);
        markRunFinished(db, runId, "cancelled", partialOutput, "Akış kullanıcı tarafından iptal edildi.");
        await onEvent({
          type: "run_done",
          runId,
          status: "cancelled",
          finalOutput: partialOutput,
          error: "Akış kullanıcı tarafından iptal edildi.",
        });
        return runId;
      }
      const message = error instanceof Error ? error.message : "Adım çalıştırılırken hata oluştu.";
      markStepFinished(db, stepId, "failed", partialOutput, message);
      markRunFinished(db, runId, "failed", partialOutput, message);
      await onEvent({ type: "step_error", runId, stepIndex: i, message });
      await onEvent({
        type: "run_done",
        runId,
        status: "failed",
        finalOutput: partialOutput,
        error: message,
      });
      return runId;
    }
  }

  const finalOutput = previousOutputs[previousOutputs.length - 1]?.output ?? "";
  markRunFinished(db, runId, "completed", finalOutput);
  await onEvent({
    type: "run_done",
    runId,
    status: "completed",
    finalOutput,
  });
  return runId;
}
