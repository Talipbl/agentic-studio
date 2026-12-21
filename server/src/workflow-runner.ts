import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { buildGroundingContext, recordMemoryItem } from "./rag.ts";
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

function bindRunController(runId: string, externalSignal: AbortSignal): {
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

function buildSequentialPrompt(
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
  const { signal, cleanup } = bindRunController(runId, options.signal);

  try {
    await onEvent({
      type: "run_start",
      runId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      mode: workflow.mode,
      steps: planned.map((item, stepIndex) => ({ stepIndex, ...item })),
    });

    const previousOutputs: Array<{ name: string; output: string }> = [];
    const grounding = await buildGroundingContext(db, {
      query: options.input,
      workspaceDir: options.workspaceDir,
    });

    for (let i = 0; i < workflow.steps.length; i++) {
      if (signal.aborted) {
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
      const prompt = buildSequentialPrompt(options.input, step, previousOutputs, grounding.text);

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
          signal,
          options.fallbackModel,
          async (text) => {
            partialOutput += text;
            await onEvent({ type: "step_delta", runId, stepIndex: i, text });
          },
        );

        if (signal.aborted) {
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
        if (signal.aborted) {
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
    if (finalOutput.trim()) {
      recordMemoryItem(db, {
        kind: "task",
        sourceId: runId,
        title: options.input.slice(0, 120),
        content: finalOutput.trim().slice(0, 2000),
      });
    }
    markRunFinished(db, runId, "completed", finalOutput);
    await onEvent({
      type: "run_done",
      runId,
      status: "completed",
      finalOutput,
    });
    return runId;
  } finally {
    cleanup();
  }
}

function extractDelegatedTasks(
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

export async function runTeamWorkflow(
  db: AppDatabase,
  workflow: WorkflowView,
  options: RunOptions,
  onEvent: (event: WorkflowRunEvent) => Promise<void>,
): Promise<string> {
  const [manager, ...specialists] = workflow.steps;
  if (!manager || specialists.length < 2) {
    throw new Error("Takım kipi için 1 yönetici ve en az 2 uzman adım gereklidir.");
  }

  const managerTargetLabel = describeStepTarget(db, manager);
  const planned = [
    {
      stepName: `${manager.name} — Görev bölme`,
      targetType: manager.targetType,
      targetLabel: managerTargetLabel,
    },
    ...specialists.map((spec) => ({
      stepName: `Uzman: ${spec.name}`,
      targetType: spec.targetType,
      targetLabel: describeStepTarget(db, spec),
    })),
    {
      stepName: `${manager.name} — Sonuç birleştirme`,
      targetType: manager.targetType,
      targetLabel: managerTargetLabel,
    },
  ];

  const { runId, stepIds } = createRunRecord(
    db,
    workflow,
    options.input,
    options.workspaceDir,
    planned,
  );
  const { signal, cleanup } = bindRunController(runId, options.signal);

  try {
    await onEvent({
      type: "run_start",
      runId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      mode: workflow.mode,
      steps: planned.map((item, stepIndex) => ({ stepIndex, ...item })),
    });

    const cancelRun = async (partial: string) => {
      markRemainingStepsCancelled(db, runId);
      markRunFinished(db, runId, "cancelled", partial, "Akış kullanıcı tarafından iptal edildi.");
      await onEvent({
        type: "run_done",
        runId,
        status: "cancelled",
        finalOutput: partial,
        error: "Akış kullanıcı tarafından iptal edildi.",
      });
      return runId;
    };

    const grounding = await buildGroundingContext(db, {
      query: options.input,
      workspaceDir: options.workspaceDir,
    });

    // 1. Yönetici görevi böler
    const specialistCatalog = specialists
      .map((s) => `- ${s.name}: ${s.instruction || "Uzman"}`)
      .join("\n");
    const planPrompt = [
      `Ana görev:\n${options.input}`,
      grounding.text,
      `Takımındaki uzmanlar:\n${specialistCatalog}`,
      `Görevi bu uzmanlara böl. Mümkünse aşağıdaki JSON biçiminde yanıt ver:\n{"tasks": [{"specialist": "Uzman Adı", "prompt": "Uzmana özel alt görev"}]}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    markStepRunning(db, stepIds[0], planPrompt);
    await onEvent({
      type: "step_start",
      runId,
      stepIndex: 0,
      stepName: planned[0].stepName,
      targetLabel: planned[0].targetLabel,
    });

    let managerPlan = "";
    try {
      managerPlan = await executeStepTarget(
        db,
        manager,
        planPrompt,
        options.workspaceDir,
        signal,
        options.fallbackModel,
        async (text) => {
          await onEvent({ type: "step_delta", runId, stepIndex: 0, text });
        },
      );
      if (signal.aborted) {
        return cancelRun(managerPlan);
      }
      markStepFinished(db, stepIds[0], "completed", managerPlan);
      await onEvent({ type: "step_done", runId, stepIndex: 0, output: managerPlan });
    } catch (error) {
      if (signal.aborted) {
        return cancelRun(managerPlan);
      }
      const message = error instanceof Error ? error.message : "Yönetici adımı başarısız oldu.";
      markStepFinished(db, stepIds[0], "failed", managerPlan, message);
      markRunFinished(db, runId, "failed", managerPlan, message);
      await onEvent({ type: "step_error", runId, stepIndex: 0, message });
      await onEvent({ type: "run_done", runId, status: "failed", finalOutput: managerPlan, error: message });
      return runId;
    }

    // 2. Uzmanlar alt görevlerini paralel yürütür
    const delegated = extractDelegatedTasks(managerPlan, specialists, options.input);
    const specialistResults: Array<{ name: string; output: string }> = new Array(specialists.length);
    let specialistError: string | null = null;

    await Promise.all(
      specialists.map(async (spec, idx) => {
        const stepIndex = idx + 1;
        const stepId = stepIds[stepIndex];
        const specPrompt = delegated.get(spec.id) ?? options.input;

        markStepRunning(db, stepId, specPrompt);
        await onEvent({
          type: "step_start",
          runId,
          stepIndex,
          stepName: planned[stepIndex].stepName,
          targetLabel: planned[stepIndex].targetLabel,
        });

        let partial = "";
        try {
          const output = await executeStepTarget(
            db,
            spec,
            specPrompt,
            options.workspaceDir,
            signal,
            options.fallbackModel,
            async (text) => {
              partial += text;
              await onEvent({ type: "step_delta", runId, stepIndex, text });
            },
          );
          if (signal.aborted) {
            markStepFinished(db, stepId, "cancelled", partial, "İptal edildi.");
            return;
          }
          markStepFinished(db, stepId, "completed", output);
          specialistResults[idx] = { name: spec.name, output };
          await onEvent({ type: "step_done", runId, stepIndex, output });
        } catch (error) {
          if (signal.aborted) {
            markStepFinished(db, stepId, "cancelled", partial, "İptal edildi.");
            return;
          }
          const message = error instanceof Error ? error.message : "Uzman adımı başarısız oldu.";
          specialistError = specialistError ?? `${spec.name}: ${message}`;
          markStepFinished(db, stepId, "failed", partial, message);
          specialistResults[idx] = { name: spec.name, output: `[Hata: ${message}]` };
          await onEvent({ type: "step_error", runId, stepIndex, message });
        }
      }),
    );

    if (signal.aborted) {
      return cancelRun("");
    }

    // 3. Yönetici uzman çıktılarını birleştirir
    const synthIndex = specialists.length + 1;
    const synthStepId = stepIds[synthIndex];
    const combinedSpecialistText = specialistResults
      .filter(Boolean)
      .map((item) => `### ${item.name}\n${item.output}`)
      .join("\n\n");
    const synthPrompt = [
      `Ana görev:\n${options.input}`,
      grounding.text,
      `Uzmanlardan gelen sonuçlar:\n${combinedSpecialistText}`,
      `Tüm uzman çıktılarını çelişkileri gidererek tek, tutarlı ve uygulanabilir bir final yanıtında birleştir.`,
    ]
      .filter(Boolean)
      .join("\n\n---\n\n");

    markStepRunning(db, synthStepId, synthPrompt);
    await onEvent({
      type: "step_start",
      runId,
      stepIndex: synthIndex,
      stepName: planned[synthIndex].stepName,
      targetLabel: planned[synthIndex].targetLabel,
    });

    let finalOutput = "";
    try {
      finalOutput = await executeStepTarget(
        db,
        manager,
        synthPrompt,
        options.workspaceDir,
        signal,
        options.fallbackModel,
        async (text) => {
          await onEvent({ type: "step_delta", runId, stepIndex: synthIndex, text });
        },
      );
      if (signal.aborted) {
        return cancelRun(finalOutput);
      }
      markStepFinished(db, synthStepId, "completed", finalOutput);
      await onEvent({ type: "step_done", runId, stepIndex: synthIndex, output: finalOutput });
      if (finalOutput.trim()) {
        recordMemoryItem(db, {
          kind: "task",
          sourceId: runId,
          title: options.input.slice(0, 120),
          content: finalOutput.trim().slice(0, 2000),
        });
      }
      markRunFinished(db, runId, "completed", finalOutput, specialistError);
      await onEvent({ type: "run_done", runId, status: "completed", finalOutput });
    } catch (error) {
      if (signal.aborted) {
        return cancelRun(finalOutput);
      }
      const message = error instanceof Error ? error.message : "Birleştirme adımı başarısız oldu.";
      markStepFinished(db, synthStepId, "failed", finalOutput, message);
      markRunFinished(db, runId, "failed", finalOutput, message);
      await onEvent({ type: "step_error", runId, stepIndex: synthIndex, message });
      await onEvent({ type: "run_done", runId, status: "failed", finalOutput, error: message });
    }

    return runId;
  } finally {
    cleanup();
  }
}
