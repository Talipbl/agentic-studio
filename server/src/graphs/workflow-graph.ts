import {
  Annotation,
  END,
  START,
  Send,
  StateGraph,
  type LangGraphRunnableConfig,
} from "@langchain/langgraph";
import type { AppDatabase } from "../db.ts";
import { buildGroundingContext, recordMemoryItem } from "../rag.ts";
import {
  bindRunController,
  buildSequentialPrompt,
  createRunRecord,
  extractDelegatedTasks,
  markRemainingStepsCancelled,
  markRunFinished,
  markStepFinished,
  markStepRunning,
  type RunOptions,
  type WorkflowRunEvent,
  type WorkflowRunStatus,
} from "../workflow-runner.ts";
import {
  describeStepTarget,
  executeStepTarget,
  type WorkflowView,
} from "../workflows.ts";
import { getSqliteCheckpointer, type CheckpointSummary } from "./checkpointer.ts";
import { recordSpan } from "../telemetry.ts";

const SequentialStateAnnotation = Annotation.Root({
  runId: Annotation<string>(),
  input: Annotation<string>(),
  workspaceDir: Annotation<string>(),
  groundingText: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "",
  }),
  stepIndex: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 0,
  }),
  previousOutputs: Annotation<Array<{ name: string; output: string }>>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  status: Annotation<WorkflowRunStatus>({
    reducer: (_left, right) => right,
    default: () => "running",
  }),
  finalOutput: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "",
  }),
  error: Annotation<string | null>({
    reducer: (_left, right) => right,
    default: () => null,
  }),
});

type SequentialState = typeof SequentialStateAnnotation.State;

type SpecialistResultEntry = {
  idx: number;
  name: string;
  output: string;
};

const TeamStateAnnotation = Annotation.Root({
  runId: Annotation<string>(),
  input: Annotation<string>(),
  workspaceDir: Annotation<string>(),
  groundingText: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "",
  }),
  managerPlan: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "",
  }),
  delegatedPrompts: Annotation<Record<string, string>>({
    reducer: (_left, right) => right,
    default: () => ({}),
  }),
  specialistResults: Annotation<SpecialistResultEntry[]>({
    reducer: (left, right) => [...left, ...right],
    default: () => [],
  }),
  specialistErrors: Annotation<string[]>({
    reducer: (left, right) => [...left, ...right],
    default: () => [],
  }),
  status: Annotation<WorkflowRunStatus>({
    reducer: (_left, right) => right,
    default: () => "running",
  }),
  finalOutput: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "",
  }),
  error: Annotation<string | null>({
    reducer: (_left, right) => right,
    default: () => null,
  }),
});

type TeamState = typeof TeamStateAnnotation.State;

type SpecialistBranchInput = {
  runId: string;
  input: string;
  workspaceDir: string;
  specIndex: number;
  specPrompt: string;
};

function emitCustomEvent(config: LangGraphRunnableConfig | undefined, event: WorkflowRunEvent): void {
  config?.writer?.(event);
}

export async function runSequentialWorkflowGraph(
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
  const checkpointer = getSqliteCheckpointer(db);

  const cancelSequential = (
    config: LangGraphRunnableConfig | undefined,
    partialOutput: string,
  ): Partial<SequentialState> => {
    markRemainingStepsCancelled(db, runId);
    markRunFinished(db, runId, "cancelled", partialOutput, "Akış kullanıcı tarafından iptal edildi.");
    emitCustomEvent(config, {
      type: "run_done",
      runId,
      status: "cancelled",
      finalOutput: partialOutput,
      error: "Akış kullanıcı tarafından iptal edildi.",
    });
    return {
      status: "cancelled",
      finalOutput: partialOutput,
      error: "Akış kullanıcı tarafından iptal edildi.",
    };
  };

  const graph = new StateGraph(SequentialStateAnnotation)
    .addNode("prepare_grounding", async (state, config) => {
      if (signal.aborted) {
        return cancelSequential(config, "");
      }
      const grounding = await buildGroundingContext(db, {
        query: state.input,
        workspaceDir: state.workspaceDir,
      });
      if (signal.aborted) {
        return cancelSequential(config, "");
      }
      return { groundingText: grounding.text };
    })
    .addNode("execute_step", async (state, config) => {
      const i = state.stepIndex;
      const prevPartial = state.previousOutputs[state.previousOutputs.length - 1]?.output ?? "";

      if (signal.aborted) {
        return cancelSequential(config, prevPartial);
      }

      const step = workflow.steps[i];
      const stepId = stepIds[i];
      const targetLabel = planned[i].targetLabel;
      const prompt = buildSequentialPrompt(
        state.input,
        step,
        state.previousOutputs,
        state.groundingText,
      );

      markStepRunning(db, stepId, prompt);
      emitCustomEvent(config, {
        type: "step_start",
        runId,
        stepIndex: i,
        stepName: step.name,
        targetLabel,
      });

      let partialOutput = "";
      const stepStartedAt = Date.now();
      try {
        const output = await executeStepTarget(
          db,
          step,
          prompt,
          state.workspaceDir,
          signal,
          options.fallbackModel,
          (text) => {
            partialOutput += text;
            emitCustomEvent(config, { type: "step_delta", runId, stepIndex: i, text });
          },
        );

        if (signal.aborted) {
          markStepFinished(db, stepId, "cancelled", partialOutput, "İptal edildi.");
          return cancelSequential(config, partialOutput);
        }

        markStepFinished(db, stepId, "completed", output);
        try {
          recordSpan(db, {
            runId,
            kind: "step",
            name: step.name,
            status: "ok",
            provider: step.providerId ?? step.targetType,
            model: step.model ?? step.cliToolId ?? step.agentId,
            latencyMs: Date.now() - stepStartedAt,
          });
        } catch {
          // yoksay
        }
        emitCustomEvent(config, { type: "step_done", runId, stepIndex: i, output });

        return {
          stepIndex: i + 1,
          previousOutputs: [...state.previousOutputs, { name: step.name, output }],
        };
      } catch (error) {
        if (signal.aborted) {
          markStepFinished(db, stepId, "cancelled", partialOutput, "İptal edildi.");
          return cancelSequential(config, partialOutput);
        }
        const message =
          error instanceof Error ? error.message : "Adım çalıştırılırken hata oluştu.";
        markStepFinished(db, stepId, "failed", partialOutput, message);
        try {
          recordSpan(db, {
            runId,
            kind: "step",
            name: step.name,
            status: "error",
            provider: step.providerId ?? step.targetType,
            model: step.model ?? step.cliToolId ?? step.agentId,
            latencyMs: Date.now() - stepStartedAt,
            error: message,
          });
        } catch {
          // yoksay
        }
        markRunFinished(db, runId, "failed", partialOutput, message);
        emitCustomEvent(config, { type: "step_error", runId, stepIndex: i, message });
        emitCustomEvent(config, {
          type: "run_done",
          runId,
          status: "failed",
          finalOutput: partialOutput,
          error: message,
        });
        return {
          status: "failed" as WorkflowRunStatus,
          finalOutput: partialOutput,
          error: message,
        };
      }
    })
    .addNode("finalize", async (state, config) => {
      if (state.status !== "running") {
        return {};
      }
      const finalOutput = state.previousOutputs[state.previousOutputs.length - 1]?.output ?? "";
      if (finalOutput.trim()) {
        recordMemoryItem(db, {
          kind: "task",
          sourceId: runId,
          title: state.input.slice(0, 120),
          content: finalOutput.trim().slice(0, 2000),
        });
      }
      markRunFinished(db, runId, "completed", finalOutput);
      emitCustomEvent(config, {
        type: "run_done",
        runId,
        status: "completed",
        finalOutput,
      });
      return {
        status: "completed" as WorkflowRunStatus,
        finalOutput,
      };
    })
    .addEdge(START, "prepare_grounding")
    .addConditionalEdges("prepare_grounding", (state) => {
      if (state.status !== "running") {
        return END;
      }
      return state.stepIndex < workflow.steps.length ? "execute_step" : "finalize";
    })
    .addConditionalEdges("execute_step", (state) => {
      if (state.status !== "running") {
        return END;
      }
      return state.stepIndex < workflow.steps.length ? "execute_step" : "finalize";
    })
    .addEdge("finalize", END)
    .compile({ checkpointer });

  let emittedRunDone = false;
  try {
    await onEvent({
      type: "run_start",
      runId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      mode: workflow.mode,
      steps: planned.map((item, stepIndex) => ({ stepIndex, ...item })),
    });

    const stream = await graph.stream(
      {
        runId,
        input: options.input,
        workspaceDir: options.workspaceDir,
      },
      {
        configurable: { thread_id: runId },
        recursionLimit: Math.max(50, workflow.steps.length * 3 + 10),
        streamMode: "custom",
      },
    );

    for await (const chunk of stream) {
      const event = chunk as WorkflowRunEvent;
      if (event.type === "run_done") {
        emittedRunDone = true;
      }
      await onEvent(event);
    }

    return runId;
  } catch (error) {
    if (!emittedRunDone) {
      const isAborted = signal.aborted;
      const message = isAborted
        ? "Akış kullanıcı tarafından iptal edildi."
        : error instanceof Error
          ? error.message
          : "İş akışı yürütülürken beklenmeyen bir hata oluştu.";
      const status: WorkflowRunStatus = isAborted ? "cancelled" : "failed";
      if (isAborted) {
        markRemainingStepsCancelled(db, runId);
      }
      markRunFinished(db, runId, status, "", message);
      await onEvent({
        type: "run_done",
        runId,
        status,
        finalOutput: "",
        error: message,
      });
    }
    return runId;
  } finally {
    cleanup();
  }
}

export async function runTeamWorkflowGraph(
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
  const checkpointer = getSqliteCheckpointer(db);

  const cancelTeam = (
    config: LangGraphRunnableConfig | undefined,
    partialOutput: string,
  ): Partial<TeamState> => {
    markRemainingStepsCancelled(db, runId);
    markRunFinished(db, runId, "cancelled", partialOutput, "Akış kullanıcı tarafından iptal edildi.");
    emitCustomEvent(config, {
      type: "run_done",
      runId,
      status: "cancelled",
      finalOutput: partialOutput,
      error: "Akış kullanıcı tarafından iptal edildi.",
    });
    return {
      status: "cancelled",
      finalOutput: partialOutput,
      error: "Akış kullanıcı tarafından iptal edildi.",
    };
  };

  const graph = new StateGraph(TeamStateAnnotation)
    .addNode("prepare_grounding", async (state, config) => {
      if (signal.aborted) {
        return cancelTeam(config, "");
      }
      const grounding = await buildGroundingContext(db, {
        query: state.input,
        workspaceDir: state.workspaceDir,
      });
      if (signal.aborted) {
        return cancelTeam(config, "");
      }
      return { groundingText: grounding.text };
    })
    .addNode("manager_plan", async (state, config) => {
      if (signal.aborted) {
        return cancelTeam(config, "");
      }
      const specialistCatalog = specialists
        .map((s) => `- ${s.name}: ${s.instruction || "Uzman"}`)
        .join("\n");
      const planPrompt = [
        `Ana görev:\n${state.input}`,
        state.groundingText,
        `Takımındaki uzmanlar:\n${specialistCatalog}`,
        `Görevi bu uzmanlara böl. Mümkünse aşağıdaki JSON biçiminde yanıt ver:\n{"tasks": [{"specialist": "Uzman Adı", "prompt": "Uzmana özel alt görev"}]}`,
      ]
        .filter(Boolean)
        .join("\n\n");

      markStepRunning(db, stepIds[0], planPrompt);
      emitCustomEvent(config, {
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
          state.workspaceDir,
          signal,
          options.fallbackModel,
          (text) => {
            emitCustomEvent(config, { type: "step_delta", runId, stepIndex: 0, text });
          },
        );
        if (signal.aborted) {
          return cancelTeam(config, managerPlan);
        }
        markStepFinished(db, stepIds[0], "completed", managerPlan);
        emitCustomEvent(config, { type: "step_done", runId, stepIndex: 0, output: managerPlan });

        const delegated = extractDelegatedTasks(managerPlan, specialists, state.input);
        const delegatedPrompts: Record<string, string> = {};
        for (const [specId, prompt] of delegated.entries()) {
          delegatedPrompts[specId] = prompt;
        }
        return { managerPlan, delegatedPrompts };
      } catch (error) {
        if (signal.aborted) {
          return cancelTeam(config, managerPlan);
        }
        const message =
          error instanceof Error ? error.message : "Yönetici adımı başarısız oldu.";
        markStepFinished(db, stepIds[0], "failed", managerPlan, message);
        markRunFinished(db, runId, "failed", managerPlan, message);
        emitCustomEvent(config, { type: "step_error", runId, stepIndex: 0, message });
        emitCustomEvent(config, {
          type: "run_done",
          runId,
          status: "failed",
          finalOutput: managerPlan,
          error: message,
        });
        return {
          status: "failed" as WorkflowRunStatus,
          finalOutput: managerPlan,
          error: message,
        };
      }
    })
    .addNode("run_specialist", async (branchState, config) => {
      const branch = branchState as unknown as SpecialistBranchInput;
      const idx = branch.specIndex;
      const spec = specialists[idx];
      const stepIndex = idx + 1;
      const stepId = stepIds[stepIndex];
      const specPrompt = branch.specPrompt;

      if (signal.aborted) {
        markStepFinished(db, stepId, "cancelled", "", "İptal edildi.");
        return {};
      }

      markStepRunning(db, stepId, specPrompt);
      emitCustomEvent(config, {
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
          branch.workspaceDir,
          signal,
          options.fallbackModel,
          (text) => {
            partial += text;
            emitCustomEvent(config, { type: "step_delta", runId, stepIndex, text });
          },
        );
        if (signal.aborted) {
          markStepFinished(db, stepId, "cancelled", partial, "İptal edildi.");
          return {};
        }
        markStepFinished(db, stepId, "completed", output);
        emitCustomEvent(config, { type: "step_done", runId, stepIndex, output });
        return {
          specialistResults: [{ idx, name: spec.name, output }],
        };
      } catch (error) {
        if (signal.aborted) {
          markStepFinished(db, stepId, "cancelled", partial, "İptal edildi.");
          return {};
        }
        const message = error instanceof Error ? error.message : "Uzman adımı başarısız oldu.";
        markStepFinished(db, stepId, "failed", partial, message);
        emitCustomEvent(config, { type: "step_error", runId, stepIndex, message });
        return {
          specialistResults: [{ idx, name: spec.name, output: `[Hata: ${message}]` }],
          specialistErrors: [`${spec.name}: ${message}`],
        };
      }
    })
    .addNode("manager_synthesize", async (state, config) => {
      if (state.status !== "running") {
        return {};
      }
      if (signal.aborted) {
        return cancelTeam(config, "");
      }

      const synthIndex = specialists.length + 1;
      const synthStepId = stepIds[synthIndex];
      const orderedResults = [...state.specialistResults].sort((a, b) => a.idx - b.idx);
      const combinedSpecialistText = orderedResults
        .map((item) => `### ${item.name}\n${item.output}`)
        .join("\n\n");

      const synthPrompt = [
        `Ana görev:\n${state.input}`,
        state.groundingText,
        `Uzmanlardan gelen sonuçlar:\n${combinedSpecialistText}`,
        `Tüm uzman çıktılarını çelişkileri gidererek tek, tutarlı ve uygulanabilir bir final yanıtında birleştir.`,
      ]
        .filter(Boolean)
        .join("\n\n---\n\n");

      markStepRunning(db, synthStepId, synthPrompt);
      emitCustomEvent(config, {
        type: "step_start",
        runId,
        stepIndex: synthIndex,
        stepName: planned[synthIndex].stepName,
        targetLabel: planned[synthIndex].targetLabel,
      });

      let finalOutput = "";
      const specialistError = state.specialistErrors[0] ?? null;
      try {
        finalOutput = await executeStepTarget(
          db,
          manager,
          synthPrompt,
          state.workspaceDir,
          signal,
          options.fallbackModel,
          (text) => {
            emitCustomEvent(config, { type: "step_delta", runId, stepIndex: synthIndex, text });
          },
        );
        if (signal.aborted) {
          return cancelTeam(config, finalOutput);
        }
        markStepFinished(db, synthStepId, "completed", finalOutput);
        emitCustomEvent(config, { type: "step_done", runId, stepIndex: synthIndex, output: finalOutput });

        if (finalOutput.trim()) {
          recordMemoryItem(db, {
            kind: "task",
            sourceId: runId,
            title: state.input.slice(0, 120),
            content: finalOutput.trim().slice(0, 2000),
          });
        }

        markRunFinished(db, runId, "completed", finalOutput, specialistError);
        emitCustomEvent(config, {
          type: "run_done",
          runId,
          status: "completed",
          finalOutput,
        });
        return {
          status: "completed" as WorkflowRunStatus,
          finalOutput,
          error: specialistError,
        };
      } catch (error) {
        if (signal.aborted) {
          return cancelTeam(config, finalOutput);
        }
        const message =
          error instanceof Error ? error.message : "Birleştirme adımı başarısız oldu.";
        markStepFinished(db, synthStepId, "failed", finalOutput, message);
        markRunFinished(db, runId, "failed", finalOutput, message);
        emitCustomEvent(config, { type: "step_error", runId, stepIndex: synthIndex, message });
        emitCustomEvent(config, {
          type: "run_done",
          runId,
          status: "failed",
          finalOutput,
          error: message,
        });
        return {
          status: "failed" as WorkflowRunStatus,
          finalOutput,
          error: message,
        };
      }
    })
    .addEdge(START, "prepare_grounding")
    .addConditionalEdges("prepare_grounding", (state) => {
      return state.status !== "running" ? END : "manager_plan";
    })
    .addConditionalEdges("manager_plan", (state) => {
      if (state.status !== "running") {
        return END;
      }
      return specialists.map(
        (spec, specIndex) =>
          new Send("run_specialist", {
            runId: state.runId,
            input: state.input,
            workspaceDir: state.workspaceDir,
            specIndex,
            specPrompt: state.delegatedPrompts[spec.id] ?? state.input,
          } satisfies SpecialistBranchInput),
      );
    })
    .addEdge("run_specialist", "manager_synthesize")
    .addEdge("manager_synthesize", END)
    .compile({ checkpointer });

  let emittedRunDone = false;
  try {
    await onEvent({
      type: "run_start",
      runId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      mode: workflow.mode,
      steps: planned.map((item, stepIndex) => ({ stepIndex, ...item })),
    });

    const stream = await graph.stream(
      {
        runId,
        input: options.input,
        workspaceDir: options.workspaceDir,
      },
      {
        configurable: { thread_id: runId },
        recursionLimit: Math.max(50, specialists.length * 4 + 20),
        streamMode: "custom",
      },
    );

    for await (const chunk of stream) {
      const event = chunk as WorkflowRunEvent;
      if (event.type === "run_done") {
        emittedRunDone = true;
      }
      await onEvent(event);
    }

    return runId;
  } catch (error) {
    if (!emittedRunDone) {
      const isAborted = signal.aborted;
      const message = isAborted
        ? "Akış kullanıcı tarafından iptal edildi."
        : error instanceof Error
          ? error.message
          : "Takım iş akışı yürütülürken beklenmeyen bir hata oluştu.";
      const status: WorkflowRunStatus = isAborted ? "cancelled" : "failed";
      if (isAborted) {
        markRemainingStepsCancelled(db, runId);
      }
      markRunFinished(db, runId, status, "", message);
      await onEvent({
        type: "run_done",
        runId,
        status,
        finalOutput: "",
        error: message,
      });
    }
    return runId;
  } finally {
    cleanup();
  }
}

export async function runWorkflowWithLangGraph(
  db: AppDatabase,
  workflow: WorkflowView,
  options: RunOptions,
  onEvent: (event: WorkflowRunEvent) => Promise<void>,
): Promise<string> {
  if (workflow.mode === "team") {
    return runTeamWorkflowGraph(db, workflow, options, onEvent);
  }
  return runSequentialWorkflowGraph(db, workflow, options, onEvent);
}

export async function listWorkflowRunCheckpoints(
  db: AppDatabase,
  runId: string,
  limit = 50,
): Promise<CheckpointSummary[]> {
  return getSqliteCheckpointer(db).listThreadSummaries(runId, limit);
}
