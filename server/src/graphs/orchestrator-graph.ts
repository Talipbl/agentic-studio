import { randomUUID } from "node:crypto";
import {
  Annotation,
  Command,
  END,
  START,
  Send,
  StateGraph,
  interrupt,
  type LangGraphRunnableConfig,
} from "@langchain/langgraph";
import { getAgent, updateAgent } from "../agents.ts";
import { describeApproval, requestApproval } from "../approvals.ts";
import { dispatchHook } from "../hooks/index.ts";
import { recordTaskEvaluation } from "../capabilities.ts";
import { createChat } from "../chat.ts";
import { getAdapter, toCliProviderId } from "../cli-adapters/registry.ts";
import type { AppDatabase } from "../db.ts";
import { createNotification } from "../notifications.ts";
import {
  MAX_DELEGATION_ROUNDS,
  MAX_RUNAWAY_AGENTS,
  MAX_SUBAGENT_DEPTH,
  buildInventory,
  cancelOrchestrationRun,
  detectExecutionBlocker,
  detectVerificationFailure,
  parseContinueSubAgentRequests,
  parseDynamicSubAgentRequests,
  resolveManagerSelection,
  scoreCandidates,
  type ExistingGridAgent,
  type ManagerSelection,
  type OrchestrationEvent,
  type OrchestratorPlan,
  type PlannedStep,
  type PriorStepContext,
} from "../orchestrator.ts";
import {
  registerActiveOrchestrationRun,
  unregisterActiveOrchestrationRun,
  type ActiveRunHandle,
} from "../orchestrator/runtime-registry.ts";
import { addProjectDecision } from "../projects.ts";
import { buildGroundingContext, recordMemoryItem } from "../rag.ts";
import { updateAgentInstanceExternalSession } from "../studio-sessions.ts";
import {
  evaluateLiveUserMessage,
  evaluateRunningStepWatchdog,
  resolveReassignedStepTarget,
  type StepTelemetry,
} from "../supervisor.ts";
import { executeStepTarget, type WorkflowStep } from "../workflows.ts";
import { getSqliteCheckpointer, type CheckpointSummary } from "./checkpointer.ts";
import {
  clearOrchestrationRunInterrupt,
  getPersistedOrchestrationRun,
  markOrchestrationRunInterrupted,
  markOrchestrationRunTerminal,
  upsertOrchestrationRunRecord,
  type ManagerActionInterruptPayload,
} from "./hitl-store.ts";
import { logStructured, recordSpan } from "../telemetry.ts";

type StepState = "pending" | "waiting" | "running" | "done" | "stopped" | "error";

type StepOutputEntry = {
  name: string;
  output: string;
  status: "done" | "stopped" | "error";
};

const OrchestratorGraphStateAnnotation = Annotation.Root({
  runId: Annotation<string>(),
  workspaceDir: Annotation<string>(),
  projectContext: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "",
  }),
  stepsSnapshot: Annotation<PlannedStep[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  stepStates: Annotation<Record<number, StepState>>({
    reducer: (left, right) => ({ ...left, ...right }),
    default: () => ({}),
  }),
  stepOutputs: Annotation<Record<number, StepOutputEntry>>({
    reducer: (left, right) => ({ ...left, ...right }),
    default: () => ({}),
  }),
  readyIndices: Annotation<number[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  remediationRounds: Annotation<number>({
    reducer: (left, right) => Math.max(left, right),
    default: () => 0,
  }),
  managerActionIndex: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 0,
  }),
  managerActionSummaries: Annotation<string[]>({
    reducer: (_left, right) => right,
    default: () => [],
  }),
  earlyStop: Annotation<boolean>({
    reducer: (_left, right) => right,
    default: () => false,
  }),
  status: Annotation<"running" | "completed" | "failed" | "stopped">({
    reducer: (_left, right) => right,
    default: () => "running",
  }),
  finalOutput: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => "",
  }),
  finalStepName: Annotation<string | null>({
    reducer: (_left, right) => right,
    default: () => null,
  }),
});

type ExecuteStepBranchInput = {
  stepIndex: number;
};

export type ExecuteOrchestrationInput = {
  runId?: string;
  studioSessionId?: string | null;
  plan: OrchestratorPlan;
  workspaceDir: string;
  signal: AbortSignal;
  projectId?: string | null;
  ragEnabled?: boolean;
  ragIndexId?: string | null;
  priorSteps?: PriorStepContext[];
  existingAgents?: ExistingGridAgent[];
  interventionNote?: string | null;
  /**
   * Faz 3 HITL resume: Bir önceki checkpoint'te `interrupt()` ile duraklamış çalıştırmayı
   * sunucu yeniden başlatması sonrası bile `Command({ resume })` ile devam ettirir.
   */
  resumeValue?: { approved: boolean };
  /**
   * Çökme sonrası kurtarma: bekleyen HITL onayı olmadan son SQLite checkpoint'ten devam eder.
   */
  resumeFromCheckpoint?: boolean;
  /**
   * Test veya asenkron onay modları için: `interrupt()` tetiklendiğinde bellek içi bekleme
   * açmadan akışı duraklatılmış (`interrupted`) durumda bırakıp çıkar.
   */
  detachOnInterrupt?: boolean;
};

const isTerminalState = (st: StepState | undefined): boolean =>
  st === "done" || st === "stopped" || st === "error";

/**
 * Bir adımın önceki canlı CLI oturumunu (`externalSessionId`) devralıp devralamayacağını
 * güvenli biçimde belirler:
 * - Adım başka bir CLI/hedefe devredildiyse (`externalSessionId === null` veya kanal uyuşmuyorsa)
 *   eski aracın oturum kimliği ASLA yeni araca taşınmaz (ör. Antigravity ID'si Codex'e verilmez).
 */
export function resolveCompatibleResumeSessionId(
  step: Pick<PlannedStep, "targetType" | "targetId" | "externalSessionId">,
  existingAgent: Pick<ExistingGridAgent, "targetType" | "targetId" | "externalSessionId"> | null | undefined,
): string | null {
  if (typeof step.externalSessionId === "string" && step.externalSessionId.trim()) {
    if (
      existingAgent &&
      existingAgent.externalSessionId === step.externalSessionId &&
      existingAgent.targetType &&
      existingAgent.targetId &&
      (existingAgent.targetType !== step.targetType || existingAgent.targetId !== step.targetId)
    ) {
      return null;
    }
    return step.externalSessionId.trim();
  }
  if (step.externalSessionId === null) {
    // Devretme (resolveReassignedStepTarget) tarafından açıkça sıfırlandı
    return null;
  }
  if (
    existingAgent?.externalSessionId &&
    existingAgent.targetType === step.targetType &&
    existingAgent.targetId === step.targetId
  ) {
    return existingAgent.externalSessionId;
  }
  return null;
}

export async function executeOrchestrationGraph(
  db: AppDatabase,
  input: ExecuteOrchestrationInput,
  onEvent: (event: OrchestrationEvent) => Promise<void>,
): Promise<void> {
  const { plan, workspaceDir, signal } = input;
  const runId = input.runId?.trim() || randomUUID();
  const existingAgentMap = new Map<string, ExistingGridAgent>(
    (input.existingAgents ?? []).map((item) => [item.id, item]),
  );

  const runController = new AbortController();
  const handle: ActiveRunHandle = {
    runController,
    stepControllers: new Map(),
  };
  registerActiveOrchestrationRun(runId, handle);

  const onExternalAbort = () => {
    cancelOrchestrationRun(runId);
  };
  if (signal.aborted) {
    onExternalAbort();
  } else {
    signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  // Sıralı event teslimi: hem düğüm içi `config.writer` hem düğüm dışı (watchdog / live user message) olayları sırayla gider.
  let eventChain = Promise.resolve();
  const enqueueEvent = (ev: OrchestrationEvent): Promise<void> => {
    eventChain = eventChain.then(() => onEvent(ev)).catch(() => undefined);
    return eventChain;
  };
  const emitFromNode = (
    config: LangGraphRunnableConfig | undefined,
    ev: OrchestrationEvent,
  ): void => {
    if (config?.writer) {
      config.writer(ev);
    } else {
      void enqueueEvent(ev);
    }
  };

  // Çalışma zamanı paylaşımlı yapıları (atomik stepIndex, canlı telemetri, watchdog ve live message müdahaleleri için)
  const steps: PlannedStep[] = plan.steps.map((s) => ({ ...s }));
  const hasExplicitDeps = steps.some((s) => s.dependsOn && s.dependsOn.length > 0);
  if (!hasExplicitDeps && steps.length > 1) {
    for (let i = 1; i < steps.length; i++) {
      if (!steps[i].isSubAgent) {
        steps[i].dependsOn = [steps[i - 1].id];
      }
    }
  }

  const states = new Map<number, StepState>();
  const outputs = new Map<number, StepOutputEntry>();
  const idToIndex = new Map<string, number>();
  const telemetryMap = new Map<number, StepTelemetry>();
  const pendingRestart = new Map<
    number,
    {
      revisedInstruction: string;
      reassignedStep?: PlannedStep;
      reason: string;
    }
  >();
  const checkingSteps = new Set<number>();
  let remediationRounds = 0;
  let projectContext = "";

  const makeTelemetry = (idx: number, s: PlannedStep): StepTelemetry => {
    const parentIdx = s.parentStepId ? (idToIndex.get(s.parentStepId) ?? null) : null;
    return {
      stepIndex: idx,
      stepId: s.id,
      parentStepIndex: parentIdx,
      depth: s.depth ?? (s.isSubAgent ? 1 : 0),
      checkAfterSec: s.checkAfterSec,
      name: s.name,
      targetLabel: s.targetLabel,
      targetType: s.targetType,
      targetId: s.targetId,
      providerId: s.providerId,
      model: s.model,
      instruction: s.instruction,
      status: "pending",
      startedAt: null,
      lastDeltaAt: null,
      bytesStreamed: 0,
      outputTail: "",
      recoveryCount: 0,
      watchdogChecks: 0,
      nextCheckAt: 0,
    };
  };

  steps.forEach((s, idx) => {
    states.set(idx, "pending");
    idToIndex.set(s.id, idx);
    telemetryMap.set(idx, makeTelemetry(idx, s));
  });

  handle.getTelemetry = () => Array.from(telemetryMap.values());

  const runtimeInventory = await buildInventory(db);
  const runtimeCandidates = scoreCandidates(runtimeInventory, plan.domain, null);
  const supervisorManager: ManagerSelection =
    plan.managerProviderId && plan.managerModel
      ? {
          mode: plan.managerMode,
          providerId: plan.managerProviderId,
          model: plan.managerModel,
          label: plan.managerLabel,
        }
      : resolveManagerSelection(db, runtimeInventory, { managerMode: "auto" });

  const buildParentWatchdogContext = (sIdx: number) => {
    const targetStep = steps[sIdx];
    if (!targetStep?.parentStepId) return null;
    const parentIdx = idToIndex.get(targetStep.parentStepId);
    if (parentIdx === undefined) return null;
    const parentStep = steps[parentIdx];
    if (!parentStep) return null;

    let supervisorSelection: ManagerSelection | null = null;
    if (parentStep.targetType === "cli" && parentStep.targetId) {
      const cliProvider = toCliProviderId(parentStep.targetId);
      const cliModel =
        parentStep.model && parentStep.model !== "auto"
          ? parentStep.model
          : runtimeInventory.readyCliTools.find((t) => t.id === parentStep.targetId)?.models?.[0] ??
            "default";
      supervisorSelection = {
        mode: "explicit",
        providerId: cliProvider,
        model: cliModel,
        label: parentStep.targetLabel,
      };
    } else if (parentStep.providerId && parentStep.model) {
      supervisorSelection = {
        mode: "explicit",
        providerId: parentStep.providerId,
        model: parentStep.model,
        label: parentStep.targetLabel,
      };
    }

    return {
      parentIdx,
      name: parentStep.name,
      instruction: parentStep.instruction,
      supervisorSelection,
    };
  };

  const resolveStepModel = (step: PlannedStep): PlannedStep => {
    const isAutoModel = !step.model || step.model === "auto" || step.targetId === "auto";
    if (!isAutoModel) return step;

    if (step.targetType === "cli") {
      const cliCandidate =
        runtimeCandidates.find(
          (c) => c.targetType === "cli" && c.targetId === step.targetId && c.model,
        ) ?? runtimeCandidates.find((c) => c.targetType === "cli" && c.model);
      const tool = runtimeInventory.readyCliTools.find((t) => t.id === step.targetId);
      const subAgentBalancedModel = step.isSubAgent
        ? (tool?.models?.find((m) => /medium/i.test(m)) ??
          tool?.models?.find((m) => /low|fast|flash/i.test(m)) ??
          null)
        : null;
      const resolvedModel = subAgentBalancedModel ?? cliCandidate?.model ?? tool?.models?.[0] ?? null;
      return {
        ...step,
        model: resolvedModel,
        targetLabel: resolvedModel
          ? `${tool?.name ?? step.targetId} · Auto (${resolvedModel})`
          : `${tool?.name ?? step.targetId} · Auto`,
      };
    }

    if (step.targetType === "agent") {
      const agent = runtimeInventory.agents.find((a) => a.id === step.targetId);
      const bestModel = runtimeCandidates.find((c) => c.providerId && c.model) ?? null;
      const providerId =
        step.providerId ||
        agent?.providerId ||
        bestModel?.providerId ||
        runtimeInventory.models[0]?.providerId ||
        null;
      const subAgentBalancedModel =
        step.isSubAgent && providerId
          ? (runtimeInventory.models.find(
              (m) => m.providerId === providerId && /medium/i.test(m.model),
            )?.model ??
            runtimeInventory.models.find(
              (m) => m.providerId === providerId && /low|fast|flash/i.test(m.model),
            )?.model ??
            null)
          : null;
      const model =
        (step.model && step.model !== "auto" ? step.model : null) ||
        agent?.model ||
        subAgentBalancedModel ||
        bestModel?.model ||
        runtimeInventory.models[0]?.model ||
        null;
      return {
        ...step,
        providerId,
        model,
        targetLabel: model
          ? `${agent?.name ?? step.targetId} · Auto (${model})`
          : `${agent?.name ?? step.targetId} · Auto`,
      };
    }

    const best = runtimeCandidates.find((c) => c.providerId && c.model) ?? null;
    const fallbackModel = runtimeInventory.models[0] ?? null;
    const providerId = best?.providerId ?? fallbackModel?.providerId ?? step.providerId;
    const model = best?.model ?? fallbackModel?.model ?? null;
    if (!providerId || !model) {
      const cliBest = runtimeCandidates.find((c) => c.targetType === "cli" && c.model);
      if (cliBest) {
        return {
          ...step,
          targetType: "cli",
          targetId: cliBest.targetId,
          providerId: null,
          model: cliBest.model,
          cliMode: cliBest.cliMode,
          targetLabel: `Auto (${cliBest.label})`,
        };
      }
      return step;
    }
    return {
      ...step,
      targetId: providerId,
      providerId,
      model,
      targetLabel: `Auto (${model})`,
    };
  };

  const buildPromptForStep = (idx: number, step: PlannedStep): string => {
    const upstreamIndices = (step.dependsOn ?? [])
      .map((id) => idToIndex.get(id))
      .filter((v): v is number => v !== undefined);
    const contextBlocks: string[] = [];

    if (projectContext) {
      contextBlocks.push(projectContext);
    }

    if (input.priorSteps && input.priorSteps.length > 0) {
      contextBlocks.push(
        `Önceki oturum / müdahale öncesi çıktılar:\n${input.priorSteps
          .map((p) => `### ${p.name} (${p.status})\n${p.output}`)
          .join("\n\n")}`,
      );
    }

    if (upstreamIndices.length > 0) {
      const upstreamText = upstreamIndices
        .map((uIdx) => {
          const out = outputs.get(uIdx);
          if (!out) return null;
          return `### ${out.name} (${out.status === "stopped" ? "durduruldu - kısmi çıktı" : out.status})\n${out.output}`;
        })
        .filter(Boolean)
        .join("\n\n");
      if (upstreamText) {
        contextBlocks.push(`Bağlı / alt ajan çıktıları:\n${upstreamText}`);
      }
    }

    const stepDepth = step.depth ?? (step.isSubAgent ? 1 : 0);
    const canDelegateSubAgents = stepDepth < MAX_SUBAGENT_DEPTH && steps.length < MAX_RUNAWAY_AGENTS;

    const roleScopeGuard = step.isSubAgent
      ? `[Rol ve Kapsam]: Sen çok-ajanlı akıştaki "${step.name}" alt ajanısın (derinlik: ${stepDepth}). Sana verilen alt görevi doğrudan, net ve eksiksiz tamamla; yalnızca görev gerçekten bağımsız alt uzmanlık gerektiriyorsa kendi alt ajanlarını oluştur.`
      : steps.length > 1
        ? `[Rol ve Kapsam]: Sen çok-ajanlı akıştaki "${step.name}" adımısın. Diğer üst adımları üstlenme; YALNIZCA kendi adımının görevini tamamla.`
        : "";

    const delegationHint = canDelegateSubAgents
      ? "\n\n[Alt Ajan Yeteneği]: Bu görevi kendi kararınla paralel alt görevlere bölmek istersen, yanıtında ihtiyacın olduğu kadar şu direktiften yazabilirsin (kendi CLI içinden gizli iç ajan başlatma, yalnızca bu direktifi kullan):\n[[SUBAGENT: {\"name\":\"Alt Ajan Adı\",\"instruction\":\"Alt ajanın yapacağı net iş\",\"targetId\":\"isteğe bağlı (codex|antigravity|claude|cursor)\",\"model\":\"isteğe bağlı model veya auto\",\"checkAfterSec\":45}]]\nAlt ajan direktifi yazarsan sistem o alt ajanları paralel çalıştırır, uzun sürerse veya takılırsa senin adına denetler ve sonuçlarını sana geri verir. Sonuçlar geldikten sonra yetersiz kalan bir alt ajanı kendi oturumundan devam ettirmek için [[CONTINUE_SUBAGENT: {\"name\":\"Alt Ajan Adı\",\"instruction\":\"Düzeltme/ek talimat\"}]] yazabilirsin. Gerekmiyorsa direktif yazma, doğrudan yanıtla."
      : "";

    const reconciliationHint =
      upstreamIndices.length >= 2
        ? "\n\n[Birbirini Etkileyen Kararları Uzlaştırma]: Yukarıdaki paralel ajanlar aynı anda çalışıp birbirini etkileyen veya çelişen kararlar almış olabilir. Önce karar etkileşimlerini ve çelişkileri açıkça tespit et, ardından her çelişki için uzlaştırılmış nihai kararı ve gerekçesini belirt."
        : "";

    const existingAgent = step.existingNodeId ? existingAgentMap.get(step.existingNodeId) : null;
    const compatibleSessionId = resolveCompatibleResumeSessionId(step, existingAgent);
    const hasLiveCliSession = Boolean(step.action === "continue" && compatibleSessionId);
    if (hasLiveCliSession) {
      const continueBlocks: string[] = [];
      if (upstreamIndices.length > 0) {
        const upstreamText = upstreamIndices
          .map((uIdx) => {
            const out = outputs.get(uIdx);
            if (!out) return null;
            return `### ${out.name} (${out.status})\n${out.output}`;
          })
          .filter(Boolean)
          .join("\n\n");
        if (upstreamText) {
          continueBlocks.push(`Bağlı ajan çıktıları:\n${upstreamText}`);
        }
      }
      continueBlocks.push(
        `Yeni devam talimatı (${step.name}):\n${step.instruction}${reconciliationHint}${delegationHint}`,
      );
      return continueBlocks.join("\n\n---\n\n");
    }

    // Kanal değiştiği için eski CLI oturumu taşınamadıysa önceki ajanın son çıktısını bağlama ekle
    if (existingAgent && !hasLiveCliSession && existingAgent.lastOutput?.trim()) {
      contextBlocks.push(
        `Devralınan önceki ajanın (${existingAgent.name}) son çıktısı:\n${existingAgent.lastOutput.trim().slice(0, 2400)}`,
      );
    }

    if (step.isSubAgent && contextBlocks.length === 0) {
      return [
        roleScopeGuard,
        `Sana verilen alt görev (${step.name}):\n${step.instruction}${delegationHint}`,
      ].join("\n\n");
    }

    if (contextBlocks.length === 0) {
      return [
        roleScopeGuard,
        `Ana görev:\n${plan.task}`,
        `Bu adımdaki görevin (${step.name}):\n${step.instruction}${delegationHint}`,
      ]
        .filter(Boolean)
        .join("\n\n---\n\n");
    }
    return [
      roleScopeGuard,
      `Genel görev bağlamı (yalnızca referans):\n${plan.task}`,
      ...contextBlocks,
      `Bu adımdaki görevin (${step.name}):\n${step.instruction}${reconciliationHint}${delegationHint}`,
    ]
      .filter(Boolean)
      .join("\n\n---\n\n");
  };

  const executePromptOnce = async (
    idx: number,
    resolvedStep: PlannedStep,
    promptText: string,
    stepController: AbortController,
    config: LangGraphRunnableConfig | undefined,
  ): Promise<string> => {
    let chunkOutput = "";
    const existingAgent = resolvedStep.existingNodeId
      ? existingAgentMap.get(resolvedStep.existingNodeId)
      : null;
    const resumeSessionId = resolveCompatibleResumeSessionId(resolvedStep, existingAgent);

    const handleSessionId = (sid: string) => {
      if (!sid) return;
      resolvedStep.externalSessionId = sid;
      if (existingAgent) {
        existingAgent.targetType = resolvedStep.targetType;
        existingAgent.targetId = resolvedStep.targetId;
        existingAgent.model = resolvedStep.model;
        existingAgent.externalSessionId = sid;
      }
      if (resolvedStep.existingNodeId) {
        try {
          updateAgentInstanceExternalSession(db, resolvedStep.existingNodeId, sid);
        } catch {
          // yoksay
        }
      }
      emitFromNode(config, {
        type: "step_session",
        stepIndex: idx,
        externalSessionId: sid,
        existingNodeId: resolvedStep.existingNodeId ?? null,
      });
    };

    const recordDeltaTelemetry = (text: string) => {
      const tel = telemetryMap.get(idx);
      if (!tel) return;
      tel.lastDeltaAt = Date.now();
      tel.bytesStreamed += Buffer.byteLength(text, "utf8");
      tel.outputTail = (tel.outputTail + text).slice(-2400);
    };
    const recordActivityTelemetry = () => {
      const tel = telemetryMap.get(idx);
      if (!tel) return;
      tel.lastDeltaAt = Date.now();
    };

    let rawStdoutBuf = "";
    let rawStderrBuf = "";
    let rawFlushTimer: ReturnType<typeof setTimeout> | null = null;
    const flushCliRaw = () => {
      if (rawFlushTimer) {
        clearTimeout(rawFlushTimer);
        rawFlushTimer = null;
      }
      if (rawStdoutBuf) {
        const text = rawStdoutBuf;
        rawStdoutBuf = "";
        emitFromNode(config, { type: "step_cli_chunk", stepIndex: idx, stream: "stdout", text });
      }
      if (rawStderrBuf) {
        const text = rawStderrBuf;
        rawStderrBuf = "";
        emitFromNode(config, { type: "step_cli_chunk", stepIndex: idx, stream: "stderr", text });
      }
    };
    const enqueueCliRaw = (stream: "stdout" | "stderr", text: string) => {
      if (!text) return;
      if (stream === "stderr") {
        rawStderrBuf = (rawStderrBuf + text).slice(-16_000);
      } else {
        rawStdoutBuf = (rawStdoutBuf + text).slice(-16_000);
      }
      if (!rawFlushTimer) {
        rawFlushTimer = setTimeout(() => {
          flushCliRaw();
        }, 150);
      }
    };

    if (resolvedStep.targetType === "cli") {
      const adapter = getAdapter(resolvedStep.targetId);
      if (!adapter) {
        throw new Error(`Oturumlu araç bulunamadı: ${resolvedStep.targetId}`);
      }
      for await (const ev of adapter.run({
        prompt: promptText,
        workspaceDir,
        model: resolvedStep.model && resolvedStep.model !== "default" ? resolvedStep.model : null,
        mode: resolvedStep.cliMode,
        sessionId: resumeSessionId,
        signal: stepController.signal,
      })) {
        if (ev.type === "session") {
          handleSessionId(ev.sessionId);
        } else if (ev.type === "delta") {
          chunkOutput += ev.text;
          recordDeltaTelemetry(ev.text);
          emitFromNode(config, { type: "step_delta", stepIndex: idx, text: ev.text });
        } else if (ev.type === "activity") {
          recordActivityTelemetry();
          if (ev.text.trim()) {
            emitFromNode(config, { type: "step_activity", stepIndex: idx, text: ev.text });
          }
        } else if (ev.type === "raw") {
          recordActivityTelemetry();
          enqueueCliRaw(ev.stream, ev.text);
        } else if (ev.type === "error") {
          flushCliRaw();
          throw new Error(ev.message);
        }
      }
      flushCliRaw();
      return chunkOutput.trim() || "(Çıktı yok)";
    }

    const wfStep: WorkflowStep = {
      id: resolvedStep.id,
      name: resolvedStep.name,
      instruction: resolvedStep.instruction,
      targetType: resolvedStep.targetType,
      agentId: resolvedStep.targetType === "agent" ? resolvedStep.targetId : null,
      providerId: resolvedStep.providerId,
      model: resolvedStep.model,
      cliToolId: null,
      systemPrompt: "",
    };
    return executeStepTarget(
      db,
      wfStep,
      promptText,
      workspaceDir,
      stepController.signal,
      resolvedStep.providerId && resolvedStep.model
        ? { providerId: resolvedStep.providerId, model: resolvedStep.model }
        : null,
      (text) => {
        chunkOutput += text;
        recordDeltaTelemetry(text);
        emitFromNode(config, { type: "step_delta", stepIndex: idx, text });
      },
      {
        sessionId: resumeSessionId,
        onSession: handleSessionId,
        onActivity: (text) => {
          recordActivityTelemetry();
          if (text.trim()) {
            emitFromNode(config, { type: "step_activity", stepIndex: idx, text });
          }
        },
        onRaw: (stream, text) => {
          recordActivityTelemetry();
          enqueueCliRaw(stream, text);
        },
        onQuestion: (view) => {
          recordActivityTelemetry();
          emitFromNode(config, {
            type: "step_question_required",
            stepIndex: idx,
            questionId: view.id,
            agentName: view.agentName,
            question: view.question,
            options: view.options,
            allowFreeText: view.allowFreeText,
            expiresAt: view.expiresAt,
          });
        },
        questionContext: { agentName: resolvedStep.name },
        conversationHistory: existingAgent?.conversationHistory,
      },
    ).finally(() => flushCliRaw());
  };

  const runSingleStep = async (
    idx: number,
    config: LangGraphRunnableConfig | undefined,
  ): Promise<{
    stepStates: Record<number, StepState>;
    stepOutputs: Record<number, StepOutputEntry>;
  }> => {
    const rawStep = steps[idx];
    let step = resolveStepModel(rawStep);
    steps[idx] = step;
    const startedAt = Date.now();
    const collectedStates: Record<number, StepState> = {};
    const collectedOutputs: Record<number, StepOutputEntry> = {};

    const recordFinal = (sIdx: number, st: StepState, out?: StepOutputEntry) => {
      states.set(sIdx, st);
      collectedStates[sIdx] = st;
      if (out) {
        outputs.set(sIdx, out);
        collectedOutputs[sIdx] = out;
      }
    };

    for (let attempt = 0; attempt < 3; attempt++) {
      const stepController = new AbortController();
      handle.stepControllers.set(idx, stepController);
      const onRunAbort = () => stepController.abort("run_stop");
      if (runController.signal.aborted) {
        stepController.abort("run_stop");
      } else {
        runController.signal.addEventListener("abort", onRunAbort, { once: true });
      }

      const attemptStartedAt = Date.now();
      states.set(idx, "running");
      const existingTel = telemetryMap.get(idx) ?? makeTelemetry(idx, step);
      existingTel.name = step.name;
      existingTel.targetLabel = step.targetLabel;
      existingTel.targetType = step.targetType;
      existingTel.targetId = step.targetId;
      existingTel.providerId = step.providerId;
      existingTel.model = step.model;
      existingTel.instruction = step.instruction;
      existingTel.status = "running";
      existingTel.startedAt = attemptStartedAt;
      existingTel.lastDeltaAt = null;
      existingTel.bytesStreamed = 0;
      existingTel.outputTail = "";
      existingTel.nextCheckAt = attemptStartedAt + 45_000;
      telemetryMap.set(idx, existingTel);

      emitFromNode(config, { type: "step_start", stepIndex: idx, step });

      const stepPrompt = buildPromptForStep(idx, step);
      const currentKey = `${step.targetType}:${step.targetId}:${step.model ?? ""}`;
      const autoKey = `${step.targetType}:${step.targetId}:auto`;
      const wasOverridden = Boolean(
        step.recommendedKey &&
          step.recommendedKey !== "model:auto:auto" &&
          step.recommendedKey !== autoKey &&
          currentKey !== step.recommendedKey,
      );
      let stepOutput = "";

      try {
        stepOutput = await executePromptOnce(idx, step, stepPrompt, stepController, config);

        const restartSpec = pendingRestart.get(idx);
        if (restartSpec && !runController.signal.aborted && attempt < 2) {
          pendingRestart.delete(idx);
          step = resolveStepModel(
            restartSpec.reassignedStep
              ? { ...restartSpec.reassignedStep, instruction: restartSpec.revisedInstruction }
              : { ...step, instruction: restartSpec.revisedInstruction },
          );
          steps[idx] = step;
          emitFromNode(config, {
            type: "step_reassigned",
            stepIndex: idx,
            step,
            reason: restartSpec.reason,
            attempt: attempt + 2,
          });
          continue;
        }

        if (stepController.signal.aborted) {
          const latencyMs = Date.now() - startedAt;
          const partial = stepOutput.trim() || "(Durduruldu — henüz çıktı üretilmedi)";
          existingTel.status = "stopped";
          recordFinal(idx, "stopped", { name: step.name, output: partial, status: "stopped" });
          emitFromNode(config, {
            type: "step_stopped",
            stepIndex: idx,
            partialOutput: partial,
            reason: runController.signal.aborted
              ? "Akış kullanıcı tarafından durduruldu."
              : "Ajan durduruldu.",
            latencyMs,
          });
          return { stepStates: collectedStates, stepOutputs: collectedOutputs };
        }

        const outputIsEmpty = stepOutput.trim() === "" || stepOutput.trim() === "(Çıktı yok)";
        const outputIsBlocked =
          !outputIsEmpty &&
          !detectVerificationFailure(stepOutput) &&
          detectExecutionBlocker(stepOutput);

        if (
          (outputIsEmpty || outputIsBlocked) &&
          existingTel.recoveryCount < 1 &&
          attempt < 2 &&
          !runController.signal.aborted
        ) {
          existingTel.recoveryCount += 1;
          const parentCtx = buildParentWatchdogContext(idx);
          const decision = await evaluateRunningStepWatchdog(db, {
            task: plan.task,
            workspaceDir,
            manager: supervisorManager,
            inventory: runtimeInventory,
            telemetry: existingTel,
            trigger: outputIsEmpty ? "empty_output" : "blocked_output",
            errorDetail: outputIsBlocked ? stepOutput.slice(0, 300) : null,
            parentContext: parentCtx,
          });
          if (
            decision.action === "cancel_and_reassign" ||
            decision.action === "revise_and_restart"
          ) {
            const nextStep =
              decision.action === "cancel_and_reassign"
                ? resolveReassignedStepTarget(
                    step,
                    runtimeInventory,
                    {
                      targetType: decision.newTargetType,
                      targetId: decision.newTargetId,
                      providerId: decision.newProviderId,
                      model: decision.newModel,
                    },
                    true,
                  )
                : { ...step };
            nextStep.instruction = decision.revisedInstruction;
            step = resolveStepModel(nextStep);
            steps[idx] = step;
            emitFromNode(config, {
              type: "manager_supervision",
              stepIndex: idx,
              supervisorName: parentCtx ? parentCtx.name : "Yönetici Ajan",
              parentStepIndex: parentCtx?.parentIdx ?? null,
              action: decision.action,
              reason: decision.reason,
              elapsedMs: Date.now() - attemptStartedAt,
              silentMs: Date.now() - attemptStartedAt,
              newTargetLabel: step.targetLabel,
            });
            emitFromNode(config, {
              type: "step_reassigned",
              stepIndex: idx,
              step,
              reason: decision.reason,
              attempt: attempt + 2,
            });
            continue;
          }
        }

        // Çok turlu özyinelemeli alt ajan delegasyonu + canlı oturum devamı
        const currentDepth = step.depth ?? (step.isSubAgent ? 1 : 0);
        const ownedSubAgents = new Map<number, { stepIndex: number; name: string; turn: number }>();
        let latestRoundOutput = stepOutput;
        const baseChannelLabel = step.targetLabel.split(" · ")[0] || step.targetId;

        for (let delegationRound = 0; delegationRound < MAX_DELEGATION_ROUNDS; delegationRound++) {
          const dynamicRequests =
            currentDepth < MAX_SUBAGENT_DEPTH && steps.length < MAX_RUNAWAY_AGENTS
              ? parseDynamicSubAgentRequests(latestRoundOutput)
              : [];
          const continueRequests = parseContinueSubAgentRequests(latestRoundOutput);

          if (dynamicRequests.length === 0 && continueRequests.length === 0) {
            break;
          }

          const activeRoundIndices: number[] = [];

          for (const req of dynamicRequests) {
            if (steps.length >= MAX_RUNAWAY_AGENTS) break;
            const subId = randomUUID();
            let subStep: PlannedStep = {
              id: subId,
              name: req.name,
              instruction: req.instruction,
              targetType: step.targetType,
              targetId: step.targetId,
              providerId: step.providerId,
              model: rawStep.model,
              cliMode: step.cliMode,
              targetLabel: rawStep.model ? step.targetLabel : `${baseChannelLabel} · Auto`,
              reason: `${step.name} kendi kararıyla alt ajan oluşturdu.`,
              score: step.score,
              recommendedKey: step.recommendedKey,
              parentStepId: step.id,
              isSubAgent: true,
              depth: currentDepth + 1,
              checkAfterSec: req.checkAfterSec,
            };
            if (req.targetType || req.targetId || req.providerId || req.model) {
              subStep = resolveReassignedStepTarget(
                subStep,
                runtimeInventory,
                {
                  targetType: req.targetType ?? undefined,
                  targetId: req.targetId ?? undefined,
                  providerId: req.providerId ?? undefined,
                  model: req.model ?? undefined,
                },
                false,
              );
              subStep.parentStepId = step.id;
              subStep.isSubAgent = true;
              subStep.depth = currentDepth + 1;
              subStep.checkAfterSec = req.checkAfterSec;
            }
            const subHook = await dispatchHook(
              "subagentStart",
              {
                workspaceDir,
                runId,
                sessionId: plan.planId,
                agentId: subStep.targetId,
                signal: stepController.signal,
              },
              {
                parent_step_id: step.id,
                subagent_name: subStep.name,
                target_type: subStep.targetType,
                target_id: subStep.targetId,
                instruction: subStep.instruction,
              },
              subStep.name,
            );
            if (subHook.permission === "deny") {
              emitFromNode(config, {
                type: "step_activity",
                stepIndex: idx,
                text:
                  subHook.userMessage ??
                  subHook.agentMessage ??
                  `Hook alt ajan başlatmayı engelledi: ${subStep.name}`,
              });
              continue;
            }
            const newIdx = steps.length;
            steps.push(subStep);
            idToIndex.set(subId, newIdx);
            states.set(newIdx, "pending");
            telemetryMap.set(newIdx, makeTelemetry(newIdx, subStep));
            ownedSubAgents.set(newIdx, { stepIndex: newIdx, name: subStep.name, turn: 1 });
            activeRoundIndices.push(newIdx);
            emitFromNode(config, {
              type: "subagent_spawned",
              parentStepIndex: idx,
              stepIndex: newIdx,
              step: subStep,
            });
          }

          for (const cReq of continueRequests) {
            let matchedChild: { stepIndex: number; name: string; turn: number } | undefined;
            if (cReq.stepIndex !== undefined && ownedSubAgents.has(cReq.stepIndex)) {
              matchedChild = ownedSubAgents.get(cReq.stepIndex);
            } else if (cReq.name) {
              const needle = cReq.name.trim().toLowerCase();
              for (const entry of ownedSubAgents.values()) {
                if (entry.name.trim().toLowerCase() === needle) {
                  matchedChild = entry;
                  break;
                }
              }
            }
            if (!matchedChild) continue;
            const childIdx = matchedChild.stepIndex;
            if (activeRoundIndices.includes(childIdx)) continue;

            const childStep = steps[childIdx];
            if (!childStep) continue;
            matchedChild.turn += 1;
            childStep.instruction = cReq.instruction;
            childStep.action = "continue";
            if (cReq.checkAfterSec) {
              childStep.checkAfterSec = cReq.checkAfterSec;
            }
            states.set(childIdx, "pending");
            const childTel = telemetryMap.get(childIdx);
            if (childTel) {
              childTel.instruction = cReq.instruction;
              childTel.checkAfterSec = childStep.checkAfterSec;
              childTel.status = "pending";
              childTel.recoveryCount = 0;
            }
            activeRoundIndices.push(childIdx);
            emitFromNode(config, {
              type: "subagent_continued",
              parentStepIndex: idx,
              stepIndex: childIdx,
              instruction: cReq.instruction,
              turn: matchedChild.turn,
            });
          }

          if (activeRoundIndices.length === 0) {
            break;
          }

          states.set(idx, "waiting");
          existingTel.status = "waiting";
          emitFromNode(config, {
            type: "step_waiting",
            stepIndex: idx,
            waitingFor: activeRoundIndices,
            reason: `${activeRoundIndices.length} alt ajanın tamamlanması bekleniyor (tur ${delegationRound + 1})`,
          });

          const subResults = await Promise.all(
            activeRoundIndices.map((sIdx) => runSingleStep(sIdx, config)),
          );
          for (const sub of subResults) {
            Object.assign(collectedStates, sub.stepStates);
            Object.assign(collectedOutputs, sub.stepOutputs);
          }
          for (const sIdx of activeRoundIndices) {
            const childStep = steps[sIdx];
            const childOut = outputs.get(sIdx);
            await dispatchHook(
              "subagentStop",
              {
                workspaceDir,
                runId,
                sessionId: plan.planId,
                agentId: childStep?.targetId ?? null,
              },
              {
                parent_step_id: step.id,
                subagent_name: childStep?.name ?? `step-${sIdx}`,
                status: childOut?.status ?? "done",
                output: (childOut?.output ?? "").slice(0, 4096),
              },
              childStep?.name ?? "",
            );
          }

          if (stepController.signal.aborted) {
            const latencyMs = Date.now() - startedAt;
            const partial = stepOutput.trim() || "(Durduruldu)";
            existingTel.status = "stopped";
            recordFinal(idx, "stopped", { name: step.name, output: partial, status: "stopped" });
            emitFromNode(config, {
              type: "step_stopped",
              stepIndex: idx,
              partialOutput: partial,
              reason: "Alt ajan beklenirken durduruldu.",
              latencyMs,
            });
            return { stepStates: collectedStates, stepOutputs: collectedOutputs };
          }

          const subSummary = activeRoundIndices
            .map((sIdx) => {
              const out = outputs.get(sIdx);
              const meta = ownedSubAgents.get(sIdx);
              return out
                ? `### [stepIndex:${sIdx}] ${out.name} (tur ${meta?.turn ?? 1}, durum: ${out.status})\n${out.output}`
                : "";
            })
            .filter(Boolean)
            .join("\n\n");

          const ownedRoster = Array.from(ownedSubAgents.values())
            .map((m) => `- stepIndex:${m.stepIndex}, name:"${m.name}" (tur ${m.turn})`)
            .join("\n");

          states.set(idx, "running");
          existingTel.status = "running";
          existingTel.lastDeltaAt = Date.now();
          emitFromNode(config, { type: "step_start", stepIndex: idx, step });
          const separator =
            delegationRound === 0
              ? "\n\n--- Alt Ajan Sonuçları Entegre Ediliyor ---\n\n"
              : `\n\n--- Alt Ajan Turu #${delegationRound + 1} Sonuçları Entegre Ediliyor ---\n\n`;
          emitFromNode(config, { type: "step_delta", stepIndex: idx, text: separator });

          const canContinueDelegating = delegationRound + 1 < MAX_DELEGATION_ROUNDS;
          const synthesisPrompt = [
            `Ana görev:\n${plan.task}`,
            `Önceki delegasyon kararın:\n${latestRoundOutput}`,
            `Bu turda çalışan alt ajanların sonuçları:\n${subSummary}`,
            `Sahip olduğun tüm alt ajanlar:\n${ownedRoster}`,
            canContinueDelegating
              ? `Alt ajanların çıktılarını değerlendir:\n1) Yeterli ve eksiksizse çelişkileri uzlaştırarak bu adımın (${step.name}) nihai çıktısını doğrudan üret (direktif yazma).\n2) Bir alt ajanın çıktısında eksik/hata varsa onu canlı oturumundan devam ettirmek için [[CONTINUE_SUBAGENT: {"stepIndex":N,"name":"Ad","instruction":"Düzeltme talimatı"}]] yazabilirsin.\n3) Ek yeni uzman alt ajan gerekiyorsa [[SUBAGENT: {"name":"...","instruction":"..."}]] yazabilirsin.`
              : `Tüm alt ajan çıktılarını uzlaştırarak bu adımın (${step.name}) eksiksiz nihai çıktısını üret. Yeni direktif yazma.`,
          ].join("\n\n---\n\n");

          const synthesisOutput = await executePromptOnce(
            idx,
            step,
            synthesisPrompt,
            stepController,
            config,
          );

          if (stepController.signal.aborted) {
            const latencyMs = Date.now() - startedAt;
            const partial = `${stepOutput}${separator}${synthesisOutput}`;
            existingTel.status = "stopped";
            recordFinal(idx, "stopped", { name: step.name, output: partial, status: "stopped" });
            emitFromNode(config, {
              type: "step_stopped",
              stepIndex: idx,
              partialOutput: partial,
              reason: "Sentez sırasında durduruldu.",
              latencyMs,
            });
            return { stepStates: collectedStates, stepOutputs: collectedOutputs };
          }

          stepOutput = `${stepOutput}${separator}${synthesisOutput}`;
          latestRoundOutput = synthesisOutput;
        }

        const latencyMs = Date.now() - startedAt;
        existingTel.status = "done";
        recordFinal(idx, "done", { name: step.name, output: stepOutput, status: "done" });
        emitFromNode(config, { type: "step_done", stepIndex: idx, output: stepOutput, latencyMs });
        try {
          recordSpan(db, {
            runId,
            kind: "step",
            name: step.name,
            status: "ok",
            provider: step.providerId ?? step.targetType,
            model: step.model ?? step.targetId,
            latencyMs,
          });
        } catch {
          // telemetri hatası akışı etkilemesin
        }

        // Kalite kapısı: doğrulama adımı BAŞARISIZ ise otomatik düzeltme adımı eklenir
        if (
          detectVerificationFailure(stepOutput) &&
          remediationRounds < 1 &&
          !runController.signal.aborted
        ) {
          const upstreamIdx = (step.dependsOn ?? [])
            .map((id) => idToIndex.get(id))
            .filter((v): v is number => v !== undefined)
            .pop();
          const source = upstreamIdx !== undefined ? steps[upstreamIdx] : undefined;
          if (source && source.targetType && source.targetId) {
            remediationRounds += 1;
            const fixId = randomUUID();
            const fixStep: PlannedStep = {
              id: fixId,
              name: `${source.name} — Düzeltme`,
              instruction: `"${step.name}" doğrulama adımı BAŞARISIZ sonuç verdi. Bağlı doğrulama raporundaki tüm bloklayıcı sorunları, eksik uygulamaları ve hataları çalışma klasöründe dosya yazarak gider. Dosyaları gerçekten oluştur/düzenle, bağımlılıkları kur ve derleme/tip kontrolünü çalıştırıp sonucu raporla.`,
              targetType: source.targetType,
              targetId: source.targetId,
              providerId: source.providerId,
              model: source.model,
              cliMode: "agent",
              targetLabel: source.targetLabel,
              reason: "Doğrulama başarısız oldu; yazma yetkili kanalla düzeltme turu açıldı.",
              score: source.score,
              recommendedKey: source.recommendedKey,
              dependsOn: [step.id],
              isSubAgent: false,
            };
            const fixIdx = steps.length;
            steps.push(fixStep);
            idToIndex.set(fixId, fixIdx);
            states.set(fixIdx, "pending");
            collectedStates[fixIdx] = "pending";
            telemetryMap.set(fixIdx, makeTelemetry(fixIdx, fixStep));
            emitFromNode(config, {
              type: "step_appended",
              stepIndex: fixIdx,
              step: fixStep,
              dependsOnIndices: [idx],
              reason: "Doğrulama başarısız; düzeltme turu otomatik eklendi.",
            });
          }
        }

        const autoNote = wasOverridden
          ? `Kullanıcı müdahalesiyle seçildi; ${plan.domainLabel} alanında ${(latencyMs / 1000).toFixed(1)}s içinde başarılı.`
          : `${plan.domainLabel} alanında ${(latencyMs / 1000).toFixed(1)}s içinde hatasız tamamlandı.`;

        const recorded = recordTaskEvaluation(db, {
          sessionId: plan.planId,
          domain: plan.domain,
          taskSummary: plan.task,
          targetType: step.targetType,
          targetId: step.targetId,
          model: step.model ?? "",
          targetLabel: step.targetLabel,
          success: true,
          latencyMs,
          wasOverridden,
          managerNote: autoNote,
        });

        emitFromNode(config, {
          type: "evaluation_recorded",
          stepIndex: idx,
          evaluation: recorded.evaluation,
          profile: recorded.profile,
        });
        return { stepStates: collectedStates, stepOutputs: collectedOutputs };
      } catch (error) {
        const latencyMs = Date.now() - startedAt;
        const restartSpec = pendingRestart.get(idx);
        if (restartSpec && !runController.signal.aborted && attempt < 2) {
          pendingRestart.delete(idx);
          step = resolveStepModel(
            restartSpec.reassignedStep
              ? { ...restartSpec.reassignedStep, instruction: restartSpec.revisedInstruction }
              : { ...step, instruction: restartSpec.revisedInstruction },
          );
          steps[idx] = step;
          emitFromNode(config, {
            type: "step_reassigned",
            stepIndex: idx,
            step,
            reason: restartSpec.reason,
            attempt: attempt + 2,
          });
          continue;
        }

        if (stepController.signal.aborted || runController.signal.aborted) {
          const partial = stepOutput.trim() || "(Durduruldu — kısmi çıktı yok)";
          existingTel.status = "stopped";
          recordFinal(idx, "stopped", { name: step.name, output: partial, status: "stopped" });
          emitFromNode(config, {
            type: "step_stopped",
            stepIndex: idx,
            partialOutput: partial,
            reason: runController.signal.aborted
              ? "Akış kullanıcı tarafından durduruldu."
              : "Ajan durduruldu.",
            latencyMs,
          });
          return { stepStates: collectedStates, stepOutputs: collectedOutputs };
        }

        const message = error instanceof Error ? error.message : "Adım çalıştırılamadı.";

        if (existingTel.recoveryCount < 1 && attempt < 2 && !runController.signal.aborted) {
          existingTel.recoveryCount += 1;
          const parentCtx = buildParentWatchdogContext(idx);
          const decision = await evaluateRunningStepWatchdog(db, {
            task: plan.task,
            workspaceDir,
            manager: supervisorManager,
            inventory: runtimeInventory,
            telemetry: existingTel,
            trigger: "step_error",
            errorDetail: message,
            parentContext: parentCtx,
          });
          if (
            decision.action === "cancel_and_reassign" ||
            decision.action === "revise_and_restart"
          ) {
            const nextStep =
              decision.action === "cancel_and_reassign"
                ? resolveReassignedStepTarget(
                    step,
                    runtimeInventory,
                    {
                      targetType: decision.newTargetType,
                      targetId: decision.newTargetId,
                      providerId: decision.newProviderId,
                      model: decision.newModel,
                    },
                    true,
                  )
                : { ...step };
            nextStep.instruction = decision.revisedInstruction;
            step = resolveStepModel(nextStep);
            steps[idx] = step;
            emitFromNode(config, {
              type: "manager_supervision",
              stepIndex: idx,
              supervisorName: parentCtx ? parentCtx.name : "Yönetici Ajan",
              parentStepIndex: parentCtx?.parentIdx ?? null,
              action: decision.action,
              reason: decision.reason,
              elapsedMs: Date.now() - attemptStartedAt,
              silentMs: Date.now() - (existingTel.lastDeltaAt ?? attemptStartedAt),
              newTargetLabel: step.targetLabel,
            });
            emitFromNode(config, {
              type: "step_reassigned",
              stepIndex: idx,
              step,
              reason: decision.reason,
              attempt: attempt + 2,
            });
            continue;
          }
        }

        existingTel.status = "error";
        recordFinal(idx, "error", { name: step.name, output: `Hata: ${message}`, status: "error" });
        emitFromNode(config, { type: "step_error", stepIndex: idx, message, latencyMs });
        try {
          recordSpan(db, {
            runId,
            kind: "step",
            name: step.name,
            status: "error",
            provider: step.providerId ?? step.targetType,
            model: step.model ?? step.targetId,
            latencyMs,
            error: message,
          });
        } catch {
          // yoksay
        }
        logStructured({
          level: "error",
          event: "orchestration_step_error",
          runId,
          stepId: step.id,
          durationMs: latencyMs,
          provider: step.providerId ?? step.targetType,
          model: step.model ?? step.targetId,
          message,
        });

        const recorded = recordTaskEvaluation(db, {
          sessionId: plan.planId,
          domain: plan.domain,
          taskSummary: plan.task,
          targetType: step.targetType,
          targetId: step.targetId,
          model: step.model ?? "",
          targetLabel: step.targetLabel,
          success: false,
          latencyMs,
          wasOverridden,
          managerNote: `Hata ile sonuçlandı: ${message.slice(0, 120)}`,
        });
        emitFromNode(config, {
          type: "evaluation_recorded",
          stepIndex: idx,
          evaluation: recorded.evaluation,
          profile: recorded.profile,
        });
        return { stepStates: collectedStates, stepOutputs: collectedOutputs };
      } finally {
        runController.signal.removeEventListener("abort", onRunAbort);
        handle.stepControllers.delete(idx);
      }
    }

    return { stepStates: collectedStates, stepOutputs: collectedOutputs };
  };

  // Canlı kullanıcı mesajı işleyici (çalışan grafı kesmeden adım ekleme / yönlendirme / yeni oturum)
  handle.deliverUserMessage = async (userMessage: string) => {
    const decision = await evaluateLiveUserMessage(db, {
      task: plan.task,
      userMessage,
      workspaceDir,
      manager: supervisorManager,
      inventory: runtimeInventory,
      steps: Array.from(telemetryMap.values()),
    });

    await enqueueEvent({
      type: "manager_live_reply",
      message: decision.reply,
      action: decision.action,
    });

    if (decision.action === "spawn_step") {
      const baseStep = steps[0] ?? {
        id: randomUUID(),
        name: decision.name,
        instruction: decision.instruction,
        targetType: runtimeCandidates[0]?.targetType ?? "model",
        targetId: runtimeCandidates[0]?.targetId ?? "auto",
        providerId: runtimeCandidates[0]?.providerId ?? null,
        model: runtimeCandidates[0]?.model ?? null,
        cliMode: runtimeCandidates[0]?.cliMode,
        targetLabel: runtimeCandidates[0]?.label ?? "Auto",
        reason: decision.reply,
        score: runtimeCandidates[0]?.score ?? 0.7,
        recommendedKey: runtimeCandidates[0]?.key ?? "model:auto:auto",
      };
      const resolved = resolveReassignedStepTarget(
        {
          ...baseStep,
          id: randomUUID(),
          name: decision.name,
          instruction: decision.instruction,
          reason: decision.reply,
          action: "spawn",
          existingNodeId: null,
          externalSessionId: null,
        },
        runtimeInventory,
        {
          targetType: decision.targetType,
          targetId: decision.targetId,
          providerId: decision.providerId,
          model: decision.model,
        },
        false,
      );
      const validDeps = (decision.dependsOnStepIndices ?? []).filter(
        (i) => i >= 0 && i < steps.length,
      );
      resolved.dependsOn = validDeps.map((i) => steps[i].id);
      const newIdx = steps.length;
      steps.push(resolved);
      idToIndex.set(resolved.id, newIdx);
      states.set(newIdx, "pending");
      telemetryMap.set(newIdx, makeTelemetry(newIdx, resolved));
      await enqueueEvent({
        type: "step_appended",
        stepIndex: newIdx,
        step: resolved,
        dependsOnIndices: validDeps,
        reason: decision.reply,
      });
    } else if (decision.action === "steer_step") {
      const tIdx = decision.targetStepIndex;
      if (tIdx >= 0 && tIdx < steps.length) {
        const currentStep = steps[tIdx];
        const updatedStep = decision.reassign
          ? resolveReassignedStepTarget(
              currentStep,
              runtimeInventory,
              {
                targetType: decision.newTargetType,
                targetId: decision.newTargetId,
                providerId: decision.newProviderId,
                model: decision.newModel,
              },
              true,
            )
          : { ...currentStep };
        updatedStep.instruction = decision.revisedInstruction;

        if (states.get(tIdx) === "running") {
          pendingRestart.set(tIdx, {
            revisedInstruction: decision.revisedInstruction,
            reassignedStep: updatedStep,
            reason: decision.reply,
          });
          handle.stepControllers.get(tIdx)?.abort("supervisor_steer");
        } else {
          steps[tIdx] = updatedStep;
          states.set(tIdx, "pending");
          await enqueueEvent({
            type: "step_reassigned",
            stepIndex: tIdx,
            step: updatedStep,
            reason: decision.reply,
            attempt: 2,
          });
        }
      }
    } else if (decision.action === "open_new_session") {
      const contextSummary = Array.from(outputs.values())
        .map((o) => `### ${o.name} (${o.status})\n${o.output.slice(0, 600)}`)
        .join("\n\n");
      await enqueueEvent({
        type: "open_new_session_requested",
        title: decision.title,
        initialTask: decision.initialTask,
        autoStart: decision.autoStart,
        contextSummary: contextSummary || undefined,
      });
    } else if (decision.action === "cancel_all_and_replan") {
      for (const [sIdx, ctrl] of handle.stepControllers.entries()) {
        pendingRestart.delete(sIdx);
        ctrl.abort("supervisor_replan");
      }
      const primary = runtimeCandidates[0];
      if (primary) {
        const replacement: PlannedStep = {
          id: randomUUID(),
          name: "Yeniden Yönlendirilen Görev",
          instruction: decision.newTask,
          targetType: primary.targetType,
          targetId: primary.targetId,
          providerId: primary.providerId,
          model: primary.model,
          cliMode: primary.cliMode,
          targetLabel: primary.label,
          reason: decision.reply,
          score: primary.score,
          recommendedKey: primary.key,
          action: "spawn",
        };
        const newIdx = steps.length;
        steps.push(replacement);
        idToIndex.set(replacement.id, newIdx);
        states.set(newIdx, "pending");
        telemetryMap.set(newIdx, makeTelemetry(newIdx, replacement));
        await enqueueEvent({
          type: "step_appended",
          stepIndex: newIdx,
          step: replacement,
          dependsOnIndices: [],
          reason: decision.reply,
        });
      }
    }

    return { ok: true, action: decision.action, reply: decision.reply };
  };

  // Canlı Süpervizör Watchdog (periyodik takılma / uzun çalışma denetimi)
  const watchdogTimer = setInterval(() => {
    if (runController.signal.aborted) return;
    const now = Date.now();
    for (const sIdx of telemetryMap.keys()) {
      if (states.get(sIdx) !== "running") continue;
      if (checkingSteps.has(sIdx) || pendingRestart.has(sIdx)) continue;
      const tel = telemetryMap.get(sIdx);
      if (!tel || !tel.startedAt || now < tel.nextCheckAt) continue;

      const elapsedMs = now - tel.startedAt;
      const silentMs = now - (tel.lastDeltaAt ?? tel.startedAt);
      const stallThresholdMs = tel.checkAfterSec
        ? Math.min(45_000, tel.checkAfterSec * 1000)
        : 45_000;
      const longRunThresholdMs = tel.checkAfterSec ? tel.checkAfterSec * 1000 : 90_000;
      const trigger =
        silentMs >= stallThresholdMs
          ? "stall"
          : elapsedMs >= longRunThresholdMs
            ? "long_run"
            : null;
      if (!trigger) continue;

      checkingSteps.add(sIdx);
      tel.watchdogChecks += 1;
      tel.nextCheckAt = now + (tel.checkAfterSec ? tel.checkAfterSec * 1000 : 60_000);

      const parentCtx = buildParentWatchdogContext(sIdx);
      const supervisorName = parentCtx ? parentCtx.name : "Yönetici Ajan";

      void (async () => {
        try {
          const decision = await evaluateRunningStepWatchdog(db, {
            task: plan.task,
            workspaceDir,
            manager: supervisorManager,
            inventory: runtimeInventory,
            telemetry: tel,
            trigger,
            parentContext: parentCtx,
          });
          if (runController.signal.aborted || states.get(sIdx) !== "running") return;

          if (decision.action === "wait") {
            tel.nextCheckAt = Date.now() + decision.nextCheckSec * 1000;
            await enqueueEvent({
              type: "manager_supervision",
              stepIndex: sIdx,
              supervisorName,
              parentStepIndex: parentCtx?.parentIdx ?? null,
              action: "wait",
              reason: decision.reason,
              elapsedMs,
              silentMs,
              nextCheckSec: decision.nextCheckSec,
            });
          } else if (
            decision.action === "revise_and_restart" ||
            decision.action === "cancel_and_reassign"
          ) {
            const reassignedStep =
              decision.action === "cancel_and_reassign"
                ? resolveReassignedStepTarget(
                    steps[sIdx],
                    runtimeInventory,
                    {
                      targetType: decision.newTargetType,
                      targetId: decision.newTargetId,
                      providerId: decision.newProviderId,
                      model: decision.newModel,
                    },
                    true,
                  )
                : { ...steps[sIdx] };
            pendingRestart.set(sIdx, {
              revisedInstruction: decision.revisedInstruction,
              reassignedStep,
              reason: decision.reason,
            });
            await enqueueEvent({
              type: "manager_supervision",
              stepIndex: sIdx,
              supervisorName,
              parentStepIndex: parentCtx?.parentIdx ?? null,
              action: decision.action,
              reason: decision.reason,
              elapsedMs,
              silentMs,
              newTargetLabel: reassignedStep.targetLabel,
            });
            handle.stepControllers.get(sIdx)?.abort("supervisor_restart");
          } else if (decision.action === "abort_step") {
            await enqueueEvent({
              type: "manager_supervision",
              stepIndex: sIdx,
              supervisorName,
              parentStepIndex: parentCtx?.parentIdx ?? null,
              action: "abort_step",
              reason: decision.reason,
              elapsedMs,
              silentMs,
            });
            handle.stepControllers.get(sIdx)?.abort("supervisor_abort");
          }
        } catch {
          // denetim hatası çalışan ajanı bozmasın
        } finally {
          checkingSteps.delete(sIdx);
        }
      })();
    }
  }, 10_000);

  const checkpointer = getSqliteCheckpointer(db);

  // Resume durumunda önceki checkpoint'ten paylaşımlı çalışma zamanı state'ini geri yükle
  if (input.resumeValue !== undefined || input.resumeFromCheckpoint) {
    clearOrchestrationRunInterrupt(db, runId);
    const saved = await checkpointer.getTuple({ configurable: { thread_id: runId } });
    const cv = saved?.checkpoint.channel_values as Record<string, unknown> | undefined;
    if (cv) {
      if (typeof cv.projectContext === "string") {
        projectContext = cv.projectContext;
      }
      if (typeof cv.remediationRounds === "number") {
        remediationRounds = cv.remediationRounds;
      }
      if (Array.isArray(cv.stepsSnapshot) && cv.stepsSnapshot.length > 0) {
        steps.length = 0;
        idToIndex.clear();
        states.clear();
        telemetryMap.clear();
        (cv.stepsSnapshot as PlannedStep[]).forEach((s, idx) => {
          const cloned = { ...s };
          steps.push(cloned);
          idToIndex.set(cloned.id, idx);
          states.set(idx, "pending");
          telemetryMap.set(idx, makeTelemetry(idx, cloned));
        });
      }
      if (cv.stepStates && typeof cv.stepStates === "object") {
        for (const [k, v] of Object.entries(cv.stepStates as Record<string, StepState>)) {
          const idx = Number(k);
          if (Number.isInteger(idx)) {
            states.set(idx, v);
            const tel = telemetryMap.get(idx);
            if (tel) tel.status = v;
          }
        }
      }
      if (cv.stepOutputs && typeof cv.stepOutputs === "object") {
        outputs.clear();
        for (const [k, v] of Object.entries(cv.stepOutputs as Record<string, StepOutputEntry>)) {
          const idx = Number(k);
          if (Number.isInteger(idx) && v) {
            outputs.set(idx, v);
          }
        }
      }
    }
  } else {
    upsertOrchestrationRunRecord(db, {
      runId,
      studioSessionId: input.studioSessionId ?? null,
      plan,
      workspaceDir,
      projectId: input.projectId ?? null,
      ragEnabled: input.ragEnabled,
      ragIndexId: input.ragIndexId ?? null,
      priorSteps: input.priorSteps,
      existingAgents: input.existingAgents,
      interventionNote: input.interventionNote ?? null,
    });
  }

  const graph = new StateGraph(OrchestratorGraphStateAnnotation)
    .addNode("prepare_context", async (_state, config) => {
      emitFromNode(config, { type: "run_started", runId });
      const promptHook = await dispatchHook(
        "beforeSubmitPrompt",
        { workspaceDir, runId, sessionId: plan.planId, signal: runController.signal },
        { prompt: plan.task, source: "orchestrator" },
        "UserPromptSubmit",
      );
      if (promptHook.permission === "deny") {
        throw new Error(
          promptHook.userMessage ??
            promptHook.agentMessage ??
            "Hook orkestrasyon görevini engelledi.",
        );
      }
      if (promptHook.updatedPrompt) {
        plan.task = promptHook.updatedPrompt;
      }
      const grounding = await buildGroundingContext(db, {
        query: plan.task,
        workspaceDir,
        projectId: input.projectId,
        ragEnabled: input.ragEnabled,
        ragIndexId: input.ragIndexId,
      });
      projectContext = [
        ...(promptHook.additionalContexts.length > 0
          ? [`[Hook bağlamı]\n${promptHook.additionalContexts.join("\n\n")}`]
          : []),
        grounding.text,
      ]
        .filter(Boolean)
        .join("\n\n");

      if (grounding.sources.length > 0) {
        emitFromNode(config, {
          type: "rag_context",
          sources: grounding.sources,
          indexLabel: grounding.index?.label ?? null,
        });
      }
      if (input.interventionNote) {
        emitFromNode(config, {
          type: "manager_intervention",
          note: input.interventionNote,
          plan,
        });
      }
      emitFromNode(config, { type: "plan_ready", plan });

      const initialStates: Record<number, StepState> = {};
      steps.forEach((_s, idx) => {
        initialStates[idx] = "pending";
      });

      return {
        projectContext,
        stepsSnapshot: steps.map((s) => ({ ...s })),
        stepStates: initialStates,
      };
    })
    .addNode("manager_actions", async (state, config) => {
      const actions = plan.managerActions ?? [];
      const idx = state.managerActionIndex;
      const action = actions[idx];
      if (!action || runController.signal.aborted) {
        return {};
      }

      const approvalArgs: Record<string, unknown> =
        action.type === "open_new_chat"
          ? {
              title: action.title,
              initialMessage: action.initialMessage,
              reason: action.reason,
            }
          : {
              agentId: action.agentId,
              agentName: action.agentName,
              systemPrompt: action.newSystemPrompt,
              reason: action.reason,
            };

      const summary = describeApproval(action.type, approvalArgs);
      const approvalId = `lg-approval:${runId}:${idx}:${action.id}`;

      // Yan etkisiz HITL kesme noktası: ilk geçişte graf checkpoint alıp duraklar;
      // Command({ resume: { approved } }) geldiğinde karar burada döner.
      const decision = interrupt<ManagerActionInterruptPayload, { approved: boolean }>({
        kind: "manager_action_approval",
        approvalId,
        runId,
        actionIndex: idx,
        action,
        summary,
        args: approvalArgs,
      });

      const approved = Boolean(decision?.approved);
      const summaries = [...state.managerActionSummaries];

      if (!approved) {
        const msg = `Kullanıcı reddetti: ${summary}`;
        summaries.push(`✗ ${msg}`);
        emitFromNode(config, {
          type: "manager_action_result",
          approvalId,
          action,
          approved: false,
          ok: false,
          output: "Kullanıcı bu aksiyonu reddetti.",
        });
      } else if (action.type === "open_new_chat") {
        const created = createChat(db, action.title);
        const msg = `Yeni sohbet penceresi açıldı: "${created.title}"`;
        summaries.push(`✓ ${msg}`);
        emitFromNode(config, {
          type: "manager_action_result",
          approvalId,
          action,
          approved: true,
          ok: true,
          output: msg,
          createdChatId: created.id,
        });
      } else {
        const target = getAgent(db, action.agentId);
        if (!target) {
          const msg = `Hedef ajan bulunamadı: ${action.agentName}`;
          summaries.push(`✗ ${msg}`);
          emitFromNode(config, {
            type: "manager_action_result",
            approvalId,
            action,
            approved: true,
            ok: false,
            output: msg,
          });
        } else {
          updateAgent(db, target.id, {
            name: target.name,
            role: target.role,
            systemPrompt: action.newSystemPrompt,
            providerId: target.providerId,
            model: target.model,
            tools: target.tools,
          });
          const msg = `"${target.name}" ajanının talimatları güncellendi.`;
          summaries.push(`✓ ${msg}`);
          emitFromNode(config, {
            type: "manager_action_result",
            approvalId,
            action,
            approved: true,
            ok: true,
            output: msg,
          });
        }
      }

      return {
        managerActionIndex: idx + 1,
        managerActionSummaries: summaries,
      };
    })
    .addNode("schedule_wave", async (_state, config) => {
      if (runController.signal.aborted) {
        return { readyIndices: [] };
      }

      const ready: number[] = [];
      const waitingUpdates: Record<number, StepState> = {};

      for (let i = 0; i < steps.length; i++) {
        const st = states.get(i);
        if (st !== "pending" && st !== "waiting") continue;

        const deps = (steps[i].dependsOn ?? [])
          .map((id) => idToIndex.get(id))
          .filter((v): v is number => v !== undefined);
        const unfinished = deps.filter((dIdx) => !isTerminalState(states.get(dIdx)));

        if (unfinished.length === 0) {
          ready.push(i);
        } else if (st === "pending") {
          states.set(i, "waiting");
          waitingUpdates[i] = "waiting";
          const tel = telemetryMap.get(i);
          if (tel) tel.status = "waiting";
          emitFromNode(config, {
            type: "step_waiting",
            stepIndex: i,
            waitingFor: unfinished,
            reason: `Bağlı ${unfinished.length} alt ajanın tamamlanması bekleniyor`,
          });
        }
      }

      return {
        readyIndices: ready,
        stepStates: waitingUpdates,
        stepsSnapshot: steps.map((s) => ({ ...s })),
        remediationRounds,
      };
    })
    .addNode("execute_step", async (branchState, config) => {
      const { stepIndex } = branchState as unknown as ExecuteStepBranchInput;
      const result = await runSingleStep(stepIndex, config);
      return {
        stepStates: result.stepStates,
        stepOutputs: result.stepOutputs,
        stepsSnapshot: steps.map((s) => ({ ...s })),
        remediationRounds,
      };
    })
    .addNode("finalize_run", async (state, config) => {
      if (steps.length === 0) {
        const finalOutput =
          plan.directReply?.trim() ||
          state.managerActionSummaries.join("\n") ||
          plan.reasoning;
        const status = runController.signal.aborted ? "stopped" : "completed";
        emitFromNode(config, {
          type: "orchestration_done",
          status,
          finalOutput,
          finalStepName: "Yönetici Ajan",
        });
        return {
          status,
          finalOutput,
          finalStepName: "Yönetici Ajan",
        };
      }

      const allStates = Array.from(states.values());
      const hasError = allStates.includes("error");
      const wasStopped = runController.signal.aborted || allStates.includes("stopped");
      const sortedOutputs = Array.from(outputs.entries()).sort((a, b) => a[0] - b[0]);
      const primaryOutputs = sortedOutputs.filter(([idx]) => !steps[idx]?.isSubAgent);
      const finalEntry = (primaryOutputs.length > 0 ? primaryOutputs : sortedOutputs).pop();
      const rawFinalOutput = finalEntry?.[1]?.output ?? "";
      const synthesisSplitRegex = /--- Alt Ajan (?:Turu #\d+ )?Sonuçları Entegre Ediliyor ---/g;
      const synthesisParts = rawFinalOutput.split(synthesisSplitRegex);
      const finalOutput =
        synthesisParts.length > 1
          ? synthesisParts[synthesisParts.length - 1].trim()
          : rawFinalOutput;
      const finalStepName = finalEntry?.[1]?.name ?? null;

      const finalStatus: "completed" | "failed" | "stopped" = wasStopped
        ? "stopped"
        : hasError
          ? "failed"
          : "completed";

      if (input.projectId && finalStatus === "completed" && finalOutput.trim()) {
        try {
          addProjectDecision(db, input.projectId, {
            sessionId: plan.planId,
            title: `${finalStepName ? `${finalStepName} — ` : ""}${plan.task.slice(0, 90)}`,
            summary: finalOutput.trim().slice(0, 2000),
          });
        } catch {
          // Proje silinmişse veya kaydedilemezse akışı bozma
        }
      }

      if (finalStatus === "completed" && finalOutput.trim()) {
        try {
          recordMemoryItem(db, {
            kind: "task",
            sourceId: plan.planId,
            projectId: input.projectId ?? null,
            title: plan.task.slice(0, 120),
            content: finalOutput.trim().slice(0, 2000),
          });
        } catch {
          // bellek yazılamazsa akışı bozma
        }
      }

      await dispatchHook(
        "stop",
        { workspaceDir, runId, sessionId: plan.planId },
        {
          source: "orchestrator",
          status: finalStatus,
          final_step_name: finalStepName ?? null,
        },
      );

      emitFromNode(config, {
        type: "orchestration_done",
        status: finalStatus,
        finalOutput,
        finalStepName: finalStepName ?? undefined,
      });

      return {
        status: finalStatus,
        finalOutput,
        finalStepName,
        stepsSnapshot: steps.map((s) => ({ ...s })),
      };
    })
    .addEdge(START, "prepare_context")
    .addConditionalEdges("prepare_context", () => {
      if (plan.managerActions && plan.managerActions.length > 0) {
        return "manager_actions";
      }
      if (steps.length === 0) {
        return "finalize_run";
      }
      return "schedule_wave";
    })
    .addConditionalEdges("manager_actions", (state) => {
      if (runController.signal.aborted) {
        return "finalize_run";
      }
      if (state.managerActionIndex < (plan.managerActions?.length ?? 0)) {
        return "manager_actions";
      }
      return steps.length === 0 ? "finalize_run" : "schedule_wave";
    })
    .addConditionalEdges("schedule_wave", (state) => {
      if (runController.signal.aborted || state.readyIndices.length === 0) {
        return "finalize_run";
      }
      return state.readyIndices.map(
        (stepIndex) => new Send("execute_step", { stepIndex } satisfies ExecuteStepBranchInput),
      );
    })
    .addEdge("execute_step", "schedule_wave")
    .addEdge("finalize_run", END)
    .compile({ checkpointer });

  let terminalStatus: "completed" | "failed" | "stopped" = "completed";
  let leftInterrupted = false;

  try {
    type GraphStreamInput = Parameters<typeof graph.stream>[0];
    let nextInput: GraphStreamInput =
      input.resumeFromCheckpoint
        ? (null as unknown as GraphStreamInput)
        : input.resumeValue !== undefined
          ? (new Command({ resume: input.resumeValue }) as GraphStreamInput)
          : { runId, workspaceDir };

    while (true) {
      let pendingInterrupt: ManagerActionInterruptPayload | null = null;

      const stream = await graph.stream(nextInput, {
        configurable: { thread_id: runId },
        recursionLimit: Math.max(100, MAX_RUNAWAY_AGENTS * 4),
        streamMode: ["custom", "updates"],
      });

      for await (const chunk of stream) {
        const [mode, data] = chunk as [string, unknown];
        if (mode === "custom") {
          const ev = data as OrchestrationEvent;
          if (ev.type === "orchestration_done") {
            terminalStatus = ev.status;
          }
          await enqueueEvent(ev);
        } else if (mode === "updates" && data && typeof data === "object") {
          const updatesObj = data as Record<string, unknown>;
          const interrupts = updatesObj.__interrupt__;
          if (Array.isArray(interrupts) && interrupts.length > 0) {
            const first = interrupts[0] as { value?: unknown } | undefined;
            const val = first?.value as ManagerActionInterruptPayload | undefined;
            if (val && val.kind === "manager_action_approval") {
              pendingInterrupt = val;
            }
          }
        }
      }

      if (!pendingInterrupt) {
        break;
      }

      // Checkpoint kaydedildi; bekleyen onayı DB'ye işle ve kullanıcıya bildir
      markOrchestrationRunInterrupted(db, runId, pendingInterrupt);
      createNotification(db, {
        kind: "approval_required",
        title: "Yönetici Ajan Onayı",
        body: pendingInterrupt.summary,
        sourceType: "approval",
        sourceId: pendingInterrupt.approvalId,
      });

      const approval = input.detachOnInterrupt
        ? null
        : requestApproval({
            id: pendingInterrupt.approvalId,
            chatId: plan.planId,
            toolName: pendingInterrupt.action.type,
            args: pendingInterrupt.args,
            signal: runController.signal,
          });

      await enqueueEvent({
        type: "manager_action_approval",
        approvalId: pendingInterrupt.approvalId,
        action: pendingInterrupt.action,
        summary: pendingInterrupt.summary,
      });

      if (!approval) {
        leftInterrupted = true;
        break;
      }

      const approved = await approval.promise;
      if (runController.signal.aborted) {
        terminalStatus = "stopped";
        await enqueueEvent({
          type: "orchestration_done",
          status: "stopped",
          finalOutput: "Onay beklenirken akış kullanıcı tarafından durduruldu.",
          finalStepName: "Yönetici Ajan",
        });
        break;
      }

      clearOrchestrationRunInterrupt(db, runId);
      nextInput = new Command({ resume: { approved } }) as GraphStreamInput;
    }

    if (!leftInterrupted) {
      markOrchestrationRunTerminal(db, runId, terminalStatus);
    }
  } catch (error) {
    if (!leftInterrupted) {
      markOrchestrationRunTerminal(db, runId, runController.signal.aborted ? "stopped" : "failed");
    }
    throw error;
  } finally {
    clearInterval(watchdogTimer);
    signal.removeEventListener("abort", onExternalAbort);
    unregisterActiveOrchestrationRun(runId);
    await eventChain;
  }
}

export async function resumeInterruptedOrchestration(
  db: AppDatabase,
  runId: string,
  options: {
    approved: boolean;
    signal: AbortSignal;
    detachOnInterrupt?: boolean;
  },
  onEvent: (event: OrchestrationEvent) => Promise<void>,
): Promise<boolean> {
  const persisted = getPersistedOrchestrationRun(db, runId);
  if (!persisted || persisted.status !== "interrupted") {
    return false;
  }

  const isCrashRecovery = !persisted.pendingApproval;
  if (isCrashRecovery) {
    clearOrchestrationRunInterrupt(db, runId);
  }

  await executeOrchestrationGraph(
    db,
    {
      runId: persisted.runId,
      studioSessionId: persisted.studioSessionId,
      plan: persisted.plan,
      workspaceDir: persisted.workspaceDir,
      projectId: persisted.projectId,
      ragEnabled: persisted.ragEnabled,
      ragIndexId: persisted.ragIndexId,
      priorSteps: persisted.priorSteps,
      existingAgents: persisted.existingAgents,
      interventionNote: persisted.interventionNote,
      signal: options.signal,
      resumeValue: isCrashRecovery ? undefined : { approved: options.approved },
      resumeFromCheckpoint: isCrashRecovery,
      detachOnInterrupt: options.detachOnInterrupt,
    },
    onEvent,
  );
  return true;
}

export async function listOrchestrationRunCheckpoints(
  db: AppDatabase,
  runId: string,
  limit = 50,
): Promise<CheckpointSummary[]> {
  return getSqliteCheckpointer(db).listThreadSummaries(runId, limit);
}
