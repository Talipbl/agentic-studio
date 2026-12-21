import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { getAgent, listAgents, MANAGER_AGENT_ID, updateAgent, type AgentView } from "./agents.ts";
import { describeApproval, requestApproval } from "./approvals.ts";
import {
  DOMAIN_LABELS,
  classifyTaskDomain,
  getPreset,
  isTaskDomain,
  listCapabilityProfiles,
  recordTaskEvaluation,
  upsertCapabilityProfile,
  type CapabilityProfile,
  type CapabilityTargetType,
  type OrchestratorPreset,
  type TaskDomain,
  type TaskEvaluation,
} from "./capabilities.ts";
import { completeText, createChat } from "./chat.ts";
import { createNotification } from "./notifications.ts";
import {
  getAdapter,
  getAllAdapterStatuses,
  parseCliProviderId,
  runCliText,
  toCliProviderId,
} from "./cli-adapters/registry.ts";
import type { CliRunMode, CliToolStatus } from "./cli-adapters/types.ts";
import { getProviderRecord, listModels, listProviders } from "./providers.ts";
import { addProjectDecision } from "./projects.ts";
import { buildGroundingContext, recordMemoryItem, type RagSource } from "./rag.ts";
import { getOrchestratorSettings } from "./settings.ts";
import { updateAgentInstanceExternalSession } from "./studio-sessions.ts";
import {
  evaluateLiveUserMessage,
  evaluateRunningStepWatchdog,
  resolveReassignedStepTarget,
  type StepTelemetry,
} from "./supervisor.ts";
import { executeStepTarget, type WorkflowStep } from "./workflows.ts";

export type InventoryModel = {
  providerId: string;
  providerName: string;
  model: string;
};

export type OrchestratorInventory = {
  cliTools: CliToolStatus[];
  readyCliTools: CliToolStatus[];
  models: InventoryModel[];
  agents: AgentView[];
  profiles: CapabilityProfile[];
};

export type ExistingGridAgent = {
  id: string;
  name: string;
  role: string;
  targetType?: CapabilityTargetType | null;
  targetId?: string | null;
  providerId?: string | null;
  model?: string | null;
  targetLabel?: string | null;
  status: string;
  externalSessionId?: string | null;
  lastOutput?: string;
  conversationHistory?: Array<{ role: "user" | "assistant"; content: string }>;
};

export type PlannedStep = {
  id: string;
  name: string;
  instruction: string;
  targetType: CapabilityTargetType;
  targetId: string;
  providerId: string | null;
  model: string | null;
  cliMode?: CliRunMode;
  targetLabel: string;
  reason: string;
  score: number;
  recommendedKey: string;
  parentStepId?: string | null;
  dependsOn?: string[];
  isSubAgent?: boolean;
  depth?: number;
  checkAfterSec?: number;
  action?: "spawn" | "continue";
  existingNodeId?: string | null;
  externalSessionId?: string | null;
  connectFromNodeIds?: string[];
};

export type ManagerMode = "auto" | "explicit";

export type ManagerSelection = {
  mode: ManagerMode;
  providerId: string | null;
  model: string | null;
  label: string | null;
};

export type ManagerAction =
  | {
      id: string;
      type: "open_new_chat";
      title: string;
      initialMessage?: string;
      autoStart?: boolean;
      contextSummary?: string;
      reason: string;
    }
  | {
      id: string;
      type: "update_agent_instructions";
      agentId: string;
      agentName: string;
      currentSystemPrompt: string;
      newSystemPrompt: string;
      reason: string;
    };

export type OrchestratorPlan = {
  planId: string;
  task: string;
  domain: TaskDomain;
  domainLabel: string;
  decidedBy: "manager_auto" | "manager_model" | "preset" | "user_override";
  presetName: string | null;
  reasoning: string;
  preserveGrid?: boolean;
  directReply?: string | null;
  steps: PlannedStep[];
  managerActions?: ManagerAction[];
  relevantProfiles: CapabilityProfile[];
  managerMode: ManagerMode;
  managerProviderId: string | null;
  managerModel: string | null;
  managerLabel: string | null;
};

export type OrchestrationEvent =
  | { type: "run_started"; runId: string }
  | { type: "manager_planning"; phase: "planning" | "intervening"; message: string }
  | { type: "manager_intervention"; note: string; plan: OrchestratorPlan }
  | { type: "plan_ready"; plan: OrchestratorPlan }
  | {
      type: "manager_action_approval";
      approvalId: string;
      action: ManagerAction;
      summary: string;
    }
  | {
      type: "manager_action_result";
      approvalId: string;
      action: ManagerAction;
      approved: boolean;
      ok: boolean;
      output: string;
      createdChatId?: string;
    }
  | { type: "subagent_spawned"; parentStepIndex: number; stepIndex: number; step: PlannedStep }
  | {
      type: "subagent_continued";
      parentStepIndex: number;
      stepIndex: number;
      instruction: string;
      turn: number;
    }
  | { type: "step_waiting"; stepIndex: number; waitingFor: number[]; reason: string }
  | { type: "step_start"; stepIndex: number; step: PlannedStep }
  | {
      type: "step_session";
      stepIndex: number;
      externalSessionId: string;
      existingNodeId?: string | null;
    }
  | { type: "step_delta"; stepIndex: number; text: string }
  | { type: "step_activity"; stepIndex: number; text: string }
  | { type: "step_cli_chunk"; stepIndex: number; stream: "stdout" | "stderr"; text: string }
  | { type: "step_done"; stepIndex: number; output: string; latencyMs: number }
  | { type: "step_stopped"; stepIndex: number; partialOutput: string; reason: string; latencyMs: number }
  | { type: "step_error"; stepIndex: number; message: string; latencyMs: number }
  | {
      type: "manager_supervision";
      stepIndex: number;
      supervisorName?: string;
      parentStepIndex?: number | null;
      action: "wait" | "revise_and_restart" | "cancel_and_reassign" | "abort_step";
      reason: string;
      elapsedMs: number;
      silentMs: number;
      nextCheckSec?: number;
      newTargetLabel?: string;
    }
  | {
      type: "step_reassigned";
      stepIndex: number;
      step: PlannedStep;
      reason: string;
      attempt: number;
    }
  | {
      type: "step_appended";
      stepIndex: number;
      step: PlannedStep;
      dependsOnIndices: number[];
      reason: string;
    }
  | {
      type: "manager_live_reply";
      message: string;
      action: string;
    }
  | {
      type: "open_new_session_requested";
      title: string;
      initialTask: string;
      autoStart: boolean;
      contextSummary?: string;
    }
  | {
      type: "evaluation_recorded";
      stepIndex: number;
      evaluation: TaskEvaluation;
      profile: CapabilityProfile;
    }
  | {
      type: "rag_context";
      sources: RagSource[];
      indexLabel: string | null;
    }
  | {
      type: "orchestration_done";
      status: "completed" | "failed" | "stopped";
      finalOutput: string;
      finalStepName?: string;
    };

export async function buildInventory(db: AppDatabase): Promise<OrchestratorInventory> {
  const [cliTools, agents, profiles] = await Promise.all([
    getAllAdapterStatuses(db),
    Promise.resolve(listAgents(db)),
    Promise.resolve(listCapabilityProfiles(db)),
  ]);

  const providers = listProviders(db);
  const modelResults = await Promise.allSettled(
    providers.map(async (provider) => {
      const record = getProviderRecord(db, provider.id);
      if (!record) return [];
      const names = await listModels(record);
      return names.map<InventoryModel>((model) => ({
        providerId: provider.id,
        providerName: provider.name,
        model,
      }));
    }),
  );

  const providerModels = modelResults.flatMap((res) =>
    res.status === "fulfilled" ? res.value : [],
  );
  const readyCliTools = cliTools.filter((tool) => tool.state === "ready");
  const cliModels: InventoryModel[] = readyCliTools.flatMap((tool) => {
    const names = tool.models && tool.models.length > 0 ? tool.models : ["default"];
    return names.map((model) => ({
      providerId: toCliProviderId(tool.id),
      providerName: tool.name,
      model,
    }));
  });

  const models = [...providerModels, ...cliModels];

  return { cliTools, readyCliTools, models, agents, profiles };
}

type Candidate = {
  key: string;
  targetType: CapabilityTargetType;
  targetId: string;
  providerId: string | null;
  model: string | null;
  label: string;
  score: number;
  reason: string;
  cliMode?: CliRunMode;
};

function findLearnedProfile(
  profiles: CapabilityProfile[],
  targetType: CapabilityTargetType,
  targetId: string,
  model: string,
  domain: TaskDomain,
): CapabilityProfile | null {
  return (
    profiles.find(
      (p) =>
        p.targetType === targetType &&
        p.targetId === targetId &&
        p.model === model &&
        p.domain === domain,
    ) ?? null
  );
}

function priorFitness(
  targetType: CapabilityTargetType,
  targetId: string,
  domain: TaskDomain,
  agent?: AgentView,
): { bonus: number; note: string } {
  if (targetType === "cli") {
    if (targetId === "antigravity") {
      if (domain === "coding" || domain === "debugging" || domain === "architecture") {
        return {
          bonus: 0.8,
          note: "Antigravity CLI (agy) Gemini ve Claude modelleriyle yerel oturumlu çalışır.",
        };
      }
      return { bonus: 0.74, note: "Antigravity CLI (agy) makine oturumuyla genel görevlerde hazırdır." };
    }
    if (targetId === "cursor") {
      if (domain === "coding" || domain === "debugging" || domain === "architecture") {
        return { bonus: 0.78, note: "Cursor CLI yerel kod tabanı araçları ve çoklu model erişimi sunar." };
      }
      return { bonus: 0.7, note: "Cursor CLI makine oturumuyla genel görevlerde hazırdır." };
    }
    if (targetId === "codex" || targetId === "claude") {
      return domain === "coding" || domain === "debugging"
        ? { bonus: 0.74, note: "Oturumlu kodlama CLI'si kodlama/hata ayıklamada güçlüdür." }
        : { bonus: 0.64, note: "Oturumlu CLI aracı kullanıma hazır." };
    }
    return { bonus: 0.6, note: "İsteğe bağlı oturumlu CLI aracı hazır." };
  }

  if (targetType === "agent" && agent) {
    const lower = `${agent.name} ${agent.role}`.toLowerCase();
    if ((domain === "coding" || domain === "debugging") && /kod|yazılım|dev/.test(lower)) {
      return { bonus: 0.72, note: `${agent.name} dosya ve terminal araçlarıyla kodlama için tanımlı.` };
    }
    if ((domain === "research" || domain === "architecture") && /araştır|analiz/.test(lower)) {
      return { bonus: 0.72, note: `${agent.name} klasör tarama ve analiz için optimize.` };
    }
    if ((domain === "writing" || domain === "general") && /asistan|genel/.test(lower)) {
      return { bonus: 0.7, note: `${agent.name} genel ve metin görevleri için uygun.` };
    }
    return { bonus: 0.6, note: `${agent.name} ajanı kullanılabilir.` };
  }

  return { bonus: 0.58, note: "Doğrudan model geçidi adayı." };
}

function scoreCandidates(
  inventory: OrchestratorInventory,
  domain: TaskDomain,
  preset: OrchestratorPreset | null,
): Candidate[] {
  const allowed = new Set<CapabilityTargetType>(
    preset?.allowedChannels ?? ["cli", "agent", "model"],
  );
  const candidates: Candidate[] = [];

  if (allowed.has("cli")) {
    for (const tool of inventory.readyCliTools) {
      const cliMode: CliRunMode =
        tool.id === "cursor"
          ? domain === "architecture" || domain === "research"
            ? "plan"
            : domain === "writing" || domain === "general"
              ? "ask"
              : "agent"
          : "agent";

      const discoveredModels = tool.models && tool.models.length > 0 ? tool.models.slice(0, 4) : [""];
      for (const model of discoveredModels) {
        const learned = findLearnedProfile(inventory.profiles, "cli", tool.id, model, domain);
        const prior = priorFitness("cli", tool.id, domain);
        let score = learned ? learned.score * 0.75 + prior.bonus * 0.25 : prior.bonus;
        // Yönetici tarafından yeni analiz edilmiş ama henüz gerçek görevde denenmemiş modellere keşif önceliği ver
        if (learned && learned.successCount === 0 && learned.failureCount === 0) {
          score += 0.06;
        }
        if (preset?.preferredChannel === "cli") score += 0.12;
        if (preset?.preferredCliToolId === tool.id) score += 0.18;
        const label = model ? `${tool.name} · ${model}` : tool.name;
        const reason = learned
          ? learned.successCount === 0 && learned.failureCount === 0
            ? `Yönetici analizi ${(learned.score * 100).toFixed(0)}% (yeni / keşif). ${learned.managerNotes || prior.note}`
            : `Öğrenilmiş skor ${(learned.score * 100).toFixed(0)}% (${learned.successCount} başarılı). ${learned.managerNotes || prior.note}`
          : prior.note;
        candidates.push({
          key: `cli:${tool.id}:${model}`,
          targetType: "cli",
          targetId: tool.id,
          providerId: null,
          model: model || null,
          label,
          score: Math.min(0.99, Number(score.toFixed(3))),
          reason,
          cliMode,
        });
      }
    }
  }

  const defaultModel = inventory.models[0] ?? null;

  if (allowed.has("agent") && inventory.models.length > 0) {
    for (const agent of inventory.agents) {
      const providerId = agent.providerId || defaultModel?.providerId || null;
      const model = agent.model || defaultModel?.model || null;
      if (!providerId || !model) continue;

      const learned = findLearnedProfile(inventory.profiles, "agent", agent.id, model, domain);
      const prior = priorFitness("agent", agent.id, domain, agent);
      let score = learned ? learned.score * 0.75 + prior.bonus * 0.25 : prior.bonus;
      if (preset?.preferredChannel === "agent") score += 0.12;
      if (preset?.preferredAgentId === agent.id) score += 0.18;

      const reason = learned
        ? `Öğrenilmiş skor ${(learned.score * 100).toFixed(0)}% (${learned.successCount} başarılı). ${learned.managerNotes || prior.note}`
        : prior.note;
      candidates.push({
        key: `agent:${agent.id}:${model}`,
        targetType: "agent",
        targetId: agent.id,
        providerId,
        model,
        label: `${agent.name} · ${model}`,
        score: Math.min(0.99, Number(score.toFixed(3))),
        reason,
      });
    }
  }

  if (allowed.has("model")) {
    for (const item of inventory.models) {
      const learned = findLearnedProfile(
        inventory.profiles,
        "model",
        item.providerId,
        item.model,
        domain,
      );
      const prior = priorFitness("model", item.providerId, domain);
      let score = learned ? learned.score * 0.75 + prior.bonus * 0.25 : prior.bonus;
      if (learned && learned.successCount === 0 && learned.failureCount === 0) {
        score += 0.06;
      }
      if (preset?.preferredChannel === "model") score += 0.12;
      if (preset?.preferredProviderId === item.providerId && preset?.preferredModel === item.model) {
        score += 0.2;
      }

      const reason = learned
        ? learned.successCount === 0 && learned.failureCount === 0
          ? `Yönetici analizi ${(learned.score * 100).toFixed(0)}% (yeni / keşif). ${learned.managerNotes || prior.note}`
          : `Öğrenilmiş skor ${(learned.score * 100).toFixed(0)}% (${learned.successCount} başarılı). ${learned.managerNotes || prior.note}`
        : prior.note;
      candidates.push({
        key: `model:${item.providerId}:${item.model}`,
        targetType: "model",
        targetId: item.providerId,
        providerId: item.providerId,
        model: item.model,
        label: `${item.model} · ${item.providerName}`,
        score: Math.min(0.99, Number(score.toFixed(3))),
        reason,
      });
    }
  }

  return candidates.sort((a, b) => b.score - a.score);
}

// Yapay adım/alt ajan limiti yok; yalnızca sonsuz döngüye karşı yüksek güvenlik tavanları:
const MAX_RUNAWAY_AGENTS = Math.max(16, Number(process.env.MAR_MAX_RUNAWAY_AGENTS ?? "64") || 64);
const MAX_DELEGATION_ROUNDS = Math.max(2, Number(process.env.MAR_MAX_DELEGATION_ROUNDS ?? "8") || 8);
const MAX_SUBAGENT_DEPTH = Math.max(2, Number(process.env.MAR_MAX_SUBAGENT_DEPTH ?? "6") || 6);

function findInventoryModel(
  inventory: OrchestratorInventory,
  providerId: string | null | undefined,
  model: string | null | undefined,
): InventoryModel | null {
  if (!providerId || !model) return null;
  return inventory.models.find((item) => item.providerId === providerId && item.model === model) ?? null;
}

function resolveManagerSelection(
  db: AppDatabase,
  inventory: OrchestratorInventory,
  input: {
    managerMode?: string | null;
    managerProviderId?: string | null;
    managerModel?: string | null;
  },
): ManagerSelection {
  const mode: ManagerMode = input.managerMode === "explicit" ? "explicit" : "auto";

  if (mode === "explicit") {
    const selected = findInventoryModel(inventory, input.managerProviderId, input.managerModel);
    if (!selected) {
      throw new Error("Seçilen orkestrasyon modeli kullanılamıyor. Sağlayıcıyı ve modeli kontrol edin.");
    }
    return {
      mode,
      providerId: selected.providerId,
      model: selected.model,
      label: `${selected.model} · ${selected.providerName}`,
    };
  }

  const saved = getOrchestratorSettings(db);
  const savedModel = findInventoryModel(inventory, saved.providerId, saved.model);
  const fallback = savedModel ?? inventory.models[0] ?? null;
  if (!fallback) {
    return { mode, providerId: null, model: null, label: null };
  }
  return {
    mode,
    providerId: fallback.providerId,
    model: fallback.model,
    label: `${fallback.model} · ${fallback.providerName}`,
  };
}

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fenced?.[1] ?? trimmed).trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Yönetici model geçerli bir JSON plan döndürmedi.");
  }
  return JSON.parse(raw.slice(start, end + 1)) as unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function cliModeFor(toolId: string, domain: TaskDomain, requested: unknown): CliRunMode {
  if (requested === "plan" || requested === "ask" || requested === "agent") {
    return requested;
  }
  if (toolId === "cursor") {
    if (domain === "architecture" || domain === "research") return "plan";
    if (domain === "writing" || domain === "general") return "ask";
  }
  return "agent";
}

function candidateScore(candidates: Candidate[], key: string): number {
  return candidates.find((item) => item.key === key)?.score ?? 0.6;
}

function validateManagerActions(
  rawActions: unknown,
  inventory: OrchestratorInventory,
): ManagerAction[] {
  if (!Array.isArray(rawActions)) {
    return [];
  }
  const actions: ManagerAction[] = [];
  for (const raw of rawActions.slice(0, 4)) {
    const row = asRecord(raw);
    if (!row) continue;
    const type = row.type;
    if (type === "open_new_chat") {
      const title =
        typeof row.title === "string" && row.title.trim() ? row.title.trim() : "Yeni sohbet";
      const initialMessage =
        typeof row.initialMessage === "string" && row.initialMessage.trim()
          ? row.initialMessage.trim()
          : undefined;
      const autoStart = row.autoStart === true;
      const contextSummary =
        typeof row.contextSummary === "string" && row.contextSummary.trim()
          ? row.contextSummary.trim()
          : undefined;
      const reason =
        typeof row.reason === "string" && row.reason.trim()
          ? row.reason.trim()
          : "Yönetici ajan yeni bir sohbet penceresi açmayı önerdi.";
      actions.push({
        id: randomUUID(),
        type: "open_new_chat",
        title,
        initialMessage,
        autoStart,
        contextSummary,
        reason,
      });
      continue;
    }
    if (type === "update_agent_instructions") {
      const rawTarget =
        typeof row.agentId === "string" && row.agentId.trim()
          ? row.agentId.trim()
          : typeof row.agentName === "string" && row.agentName.trim()
            ? row.agentName.trim()
            : "";
      const newSystemPrompt =
        typeof row.newSystemPrompt === "string" && row.newSystemPrompt.trim()
          ? row.newSystemPrompt.trim()
          : typeof row.systemPrompt === "string" && row.systemPrompt.trim()
            ? row.systemPrompt.trim()
            : "";
      if (!rawTarget || !newSystemPrompt) continue;
      const target =
        inventory.agents.find((a) => a.id === rawTarget) ??
        inventory.agents.find((a) => a.name.toLowerCase() === rawTarget.toLowerCase());
      if (!target) continue;
      const reason =
        typeof row.reason === "string" && row.reason.trim()
          ? row.reason.trim()
          : `Yönetici ajan "${target.name}" ajanının talimatlarını güncellemeyi önerdi.`;
      actions.push({
        id: randomUUID(),
        type: "update_agent_instructions",
        agentId: target.id,
        agentName: target.name,
        currentSystemPrompt: target.systemPrompt,
        newSystemPrompt,
        reason,
      });
    }
  }
  return actions;
}

function findExistingAgent(
  existingAgents: ExistingGridAgent[] | undefined,
  nodeIdRaw: unknown,
  nameRaw?: unknown,
): ExistingGridAgent | null {
  if (!existingAgents || existingAgents.length === 0) return null;
  const id = typeof nodeIdRaw === "string" ? nodeIdRaw.trim() : "";
  if (id) {
    const byId = existingAgents.find((a) => a.id === id);
    if (byId) return byId;
  }
  const name = typeof nameRaw === "string" ? nameRaw.trim().toLowerCase() : "";
  if (name) {
    const byName = existingAgents.find((a) => a.name.trim().toLowerCase() === name);
    if (byName) return byName;
  }
  return null;
}

function validateManagerSteps(
  rawSteps: unknown,
  inventory: OrchestratorInventory,
  preset: OrchestratorPreset | null,
  domain: TaskDomain,
  candidates: Candidate[],
  allowEmpty = false,
  existingAgents?: ExistingGridAgent[],
): PlannedStep[] {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    if (allowEmpty) {
      return [];
    }
    throw new Error("Yönetici model boş bir adım listesi döndürdü.");
  }

  const allowed = new Set<CapabilityTargetType>(preset?.allowedChannels ?? ["cli", "agent", "model"]);
  const defaultModel = inventory.models[0] ?? null;
  const steps: PlannedStep[] = [];
  const existingIdSet = new Set((existingAgents ?? []).map((a) => a.id));

  const idMap = new Map<string, string>();
  const rawDeps: Array<{ step: PlannedStep; deps: string[]; parentRaw: string | null }> = [];

  for (const raw of rawSteps.slice(0, MAX_RUNAWAY_AGENTS)) {
    const row = asRecord(raw);
    if (!row) continue;

    const requestedAction = row.action === "continue" ? "continue" : "spawn";
    const matchedExisting =
      requestedAction === "continue"
        ? findExistingAgent(existingAgents, row.existingNodeId, row.name)
        : null;
    const connectFromNodeIds = Array.isArray(row.connectFromNodeIds)
      ? row.connectFromNodeIds
          .filter((item): item is string => typeof item === "string" && existingIdSet.has(item.trim()))
          .map((item) => item.trim())
      : undefined;

    const stepId = randomUUID();
    const rawId = typeof row.id === "string" && row.id.trim() ? row.id.trim() : null;
    if (rawId) {
      idMap.set(rawId, stepId);
    }
    const deps = Array.isArray(row.dependsOn)
      ? row.dependsOn.filter((d): d is string => typeof d === "string" && d.trim().length > 0)
      : [];
    const parentRaw =
      typeof row.parentStepId === "string" && row.parentStepId.trim() ? row.parentStepId.trim() : null;
    const isSubAgent = Boolean(row.isSubAgent || parentRaw);

    const name =
      typeof row.name === "string" && row.name.trim()
        ? row.name.trim()
        : matchedExisting?.name || `Adım ${steps.length + 1}`;
    const instruction =
      typeof row.instruction === "string" && row.instruction.trim()
        ? row.instruction.trim()
        : "Görevi bu adımda ilerlet.";
    const reason =
      typeof row.reason === "string" && row.reason.trim()
        ? row.reason.trim()
        : matchedExisting
          ? `Mevcut "${matchedExisting.name}" ajanı üzerinden devam ediliyor.`
          : "Yönetici model bu hedefi seçti.";

    const rawTargetType = row.targetType ?? matchedExisting?.targetType ?? candidates[0]?.targetType;
    const targetType: CapabilityTargetType | null =
      rawTargetType === "cli" || rawTargetType === "agent" || rawTargetType === "model"
        ? rawTargetType
        : null;
    if (!targetType || !allowed.has(targetType)) {
      if (matchedExisting && candidates[0]) {
        const fallback = candidates[0];
        const built: PlannedStep = {
          id: stepId,
          name: matchedExisting.name,
          instruction,
          targetType: fallback.targetType,
          targetId: fallback.targetId,
          providerId: fallback.providerId,
          model: fallback.model,
          cliMode: fallback.cliMode,
          targetLabel: matchedExisting.targetLabel || fallback.label,
          reason,
          score: fallback.score,
          recommendedKey: fallback.key,
          isSubAgent,
          action: "continue",
          existingNodeId: matchedExisting.id,
          externalSessionId: matchedExisting.externalSessionId ?? null,
        };
        steps.push(built);
        rawDeps.push({ step: built, deps, parentRaw });
      }
      continue;
    }

    const requestedTargetId =
      typeof row.targetId === "string" && row.targetId.trim()
        ? row.targetId.trim()
        : matchedExisting?.targetId?.trim() || "";
    const rawRequestedModel =
      typeof row.model === "string" && row.model.trim()
        ? row.model.trim()
        : matchedExisting?.model?.trim() || null;
    const wantsAutoModel = !rawRequestedModel || rawRequestedModel.toLowerCase() === "auto";
    const requestedModel = wantsAutoModel ? null : rawRequestedModel;
    const requestedProviderId =
      typeof row.providerId === "string" && row.providerId.trim()
        ? row.providerId.trim()
        : matchedExisting?.providerId?.trim() || null;

    const continuationMeta = matchedExisting
      ? {
          action: "continue" as const,
          existingNodeId: matchedExisting.id,
          externalSessionId: matchedExisting.externalSessionId ?? null,
        }
      : {
          action: "spawn" as const,
          ...(connectFromNodeIds && connectFromNodeIds.length > 0 ? { connectFromNodeIds } : {}),
        };

    if (targetType === "cli") {
      const tool = inventory.readyCliTools.find((item) => item.id === requestedTargetId);
      if (!tool) continue;
      const model = wantsAutoModel
        ? null
        : requestedModel && tool.models?.includes(requestedModel)
          ? requestedModel
          : (tool.models?.[0] ?? requestedModel);
      const key = `cli:${tool.id}:${model ?? "auto"}`;
      const built: PlannedStep = {
        id: stepId,
        name: matchedExisting ? matchedExisting.name : name,
        instruction,
        targetType: "cli",
        targetId: tool.id,
        providerId: null,
        model,
        cliMode: cliModeFor(tool.id, domain, row.cliMode),
        targetLabel: model ? `${tool.name} · ${model}` : `${tool.name} · Auto`,
        reason,
        score: candidateScore(candidates, key),
        recommendedKey: key,
        isSubAgent,
        ...continuationMeta,
      };
      steps.push(built);
      rawDeps.push({ step: built, deps, parentRaw });
      continue;
    }

    if (targetType === "agent") {
      const agent = inventory.agents.find((item) => item.id === requestedTargetId);
      if (!agent) continue;
      const providerId = wantsAutoModel
        ? null
        : requestedProviderId || agent.providerId || defaultModel?.providerId || null;
      const model = wantsAutoModel
        ? null
        : requestedModel || agent.model || defaultModel?.model || null;
      if (!wantsAutoModel && (!providerId || !model)) continue;
      const key = `agent:${agent.id}:${model ?? "auto"}`;
      const built: PlannedStep = {
        id: stepId,
        name: matchedExisting ? matchedExisting.name : name,
        instruction,
        targetType: "agent",
        targetId: agent.id,
        providerId,
        model,
        targetLabel: model ? `${agent.name} · ${model}` : `${agent.name} · Auto`,
        reason,
        score: candidateScore(candidates, key),
        recommendedKey: key,
        isSubAgent,
        ...continuationMeta,
      };
      steps.push(built);
      rawDeps.push({ step: built, deps, parentRaw });
      continue;
    }

    const providerId = requestedProviderId || requestedTargetId;
    if (wantsAutoModel || providerId === "auto") {
      const key = "model:auto:auto";
      const built: PlannedStep = {
        id: stepId,
        name: matchedExisting ? matchedExisting.name : name,
        instruction,
        targetType: "model",
        targetId: "auto",
        providerId: null,
        model: null,
        targetLabel: "Auto · En iyi model",
        reason,
        score: candidates[0]?.score ?? 0.7,
        recommendedKey: key,
        isSubAgent,
        ...continuationMeta,
      };
      steps.push(built);
      rawDeps.push({ step: built, deps, parentRaw });
      continue;
    }
    const match =
      findInventoryModel(inventory, providerId, requestedModel) ??
      inventory.models.find((item) => item.providerId === providerId) ??
      null;
    if (!match) continue;
    const key = `model:${match.providerId}:${match.model}`;
    const built: PlannedStep = {
      id: stepId,
      name: matchedExisting ? matchedExisting.name : name,
      instruction,
      targetType: "model",
      targetId: match.providerId,
      providerId: match.providerId,
      model: match.model,
      targetLabel: `${match.model} · ${match.providerName}`,
      reason,
      score: candidateScore(candidates, key),
      recommendedKey: key,
      isSubAgent,
      ...continuationMeta,
    };
    steps.push(built);
    rawDeps.push({ step: built, deps, parentRaw });
  }

  if (steps.length === 0) {
    throw new Error("Yönetici model envanterle eşleşen bir adım üretemedi.");
  }

  const validIds = new Set(steps.map((s) => s.id));
  for (const entry of rawDeps) {
    const resolvedDeps = entry.deps
      .map((d) => idMap.get(d) ?? d)
      .filter((d) => validIds.has(d) && d !== entry.step.id);
    if (resolvedDeps.length > 0) {
      entry.step.dependsOn = Array.from(new Set(resolvedDeps));
    }
    if (entry.parentRaw) {
      const resolvedParent = idMap.get(entry.parentRaw) ?? entry.parentRaw;
      if (validIds.has(resolvedParent) && resolvedParent !== entry.step.id) {
        entry.step.parentStepId = resolvedParent;
      }
    }
  }

  return steps;
}

export type PriorStepContext = {
  name: string;
  status: "done" | "stopped" | "error";
  output: string;
};

function buildManagerPrompt(input: {
  task: string;
  workspaceDir: string;
  domain: TaskDomain;
  preset: OrchestratorPreset | null;
  inventory: OrchestratorInventory;
  managerRules?: string | null;
  projectContext?: string | null;
  existingAgents?: ExistingGridAgent[] | null;
  intervention?: {
    message: string;
    priorSteps: PriorStepContext[];
  } | null;
}): string {
  const inventorySummary = {
    cliTools: input.inventory.readyCliTools.map((tool) => ({
      id: tool.id,
      name: tool.name,
      models: (tool.models ?? []).slice(0, 12),
    })),
    agents: input.inventory.agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      role: agent.role,
      systemPrompt: agent.systemPrompt.slice(0, 600),
      providerId: agent.providerId,
      model: agent.model,
    })),
    models: input.inventory.models.slice(0, 24),
    profiles: input.inventory.profiles.slice(0, 24).map((profile) => ({
      targetType: profile.targetType,
      targetId: profile.targetId,
      model: profile.model,
      domain: profile.domain,
      score: profile.score,
      notes: profile.managerNotes,
    })),
    untriedModels: input.inventory.profiles
      .filter((p) => p.successCount === 0 && p.failureCount === 0 && (p.targetType === "cli" || p.targetType === "model"))
      .slice(0, 12)
      .map((p) => ({
        targetType: p.targetType,
        targetId: p.targetId,
        model: p.model,
        domain: p.domain,
        score: p.score,
        notes: p.managerNotes,
      })),
    preset: input.preset
      ? {
          id: input.preset.id,
          name: input.preset.name,
          preferredChannel: input.preset.preferredChannel,
          allowedChannels: input.preset.allowedChannels,
        }
      : null,
  };

  const hasExistingAgents = Boolean(input.existingAgents && input.existingAgents.length > 0);

  const parts = [
    "Sen yerel bir çok ajanlı çalışma alanının yönetici modelisin.",
    ...(input.managerRules?.trim()
      ? [`Yönetici Ajan Özel Kuralları (Ajanlar penceresinden tanımlı):\n${input.managerRules.trim()}`]
      : []),
    ...(input.projectContext?.trim() ? [input.projectContext.trim()] : []),
    "Görevi oku, uygun adımları planla ve her adıma envanterdeki gerçek bir hedef ata.",
    "Yalnızca JSON döndür. Markdown veya açıklama yazma.",
    "JSON şeması:",
    '{"domain":"coding|debugging|architecture|research|writing|general","reasoning":"kısa gerekçe","directReply":"isteğe bağlı — yeni ajan açmadan doğrudan yanıt verilecekse","managerActions":[{"type":"open_new_chat","title":"yeni sohbet başlığı","initialMessage":"yeni sohbette başlatılacak görev","autoStart":true,"contextSummary":"aktarılacak bağlam özeti","reason":"gerekçe"},{"type":"update_agent_instructions","agentId":"ajan kimliği","newSystemPrompt":"yeni talimat metni","reason":"gerekçe"}],"steps":[{"id":"s1","action":"spawn|continue","existingNodeId":"mevcut ajan id (yalnızca action=continue ise)","connectFromNodeIds":["bağlanacak mevcut ajan id (isteğe bağlı)"],"name":"adım adı","instruction":"adıma özel talimat","targetType":"cli|agent|model","targetId":"cli veya ajan kimliği ya da sağlayıcı kimliği","providerId":"model/ajan için sağlayıcı kimliği veya null","model":"model adı veya null","cliMode":"agent|plan|ask","dependsOn":["s0"],"isSubAgent":false,"reason":"neden bu hedef"}]}',
    "Kurallar:",
    "- Kullanıcı yeni bir sohbet penceresi açmanı veya başka bir ajanın talimatlarını (systemPrompt) düzenlemeni isterse ya da bunun gerekli olduğunu değerlendirirsen ilgili aksiyonu managerActions dizisine ekle. Her managerAction uygulanmadan önce kullanıcıdan onay ister.",
    "- Görev yalnızca directReply veya managerActions ile tamamlanabiliyorsa steps boş dizi ([]) olabilir; gerekmiyorsa managerActions dizisini boş bırak veya ekleme.",
    "- Bir adımda model seçimini çalışma zamanına bırakmak için \"model\": \"auto\" kullanabilirsin.",
    "- Görev birden fazla bağımsız inceleme/alt parça veya birbirini etkileyen paralel uzman kararları içeriyorsa paralel alt ajanlar oluştur (isSubAgent:true, dependsOn:[]) ve sonuçları uzlaştıran bir sentez/hakem adımı ekle (dependsOn:[\"s1\",\"s2\"]). Görevin gerektirdiği kadar adım ve alt ajan planlayabilirsin; yapay bir adım sayısı sınırı yoktur.",
    "- targetType=cli ise targetId hazır CLI kimliği olmalı.",
    "- targetType=agent ise targetId ajan kimliği olmalı.",
    "- targetType=model ise targetId ve providerId sağlayıcı kimliği, model ise listedeki model adı olmalı.",
    "- Preset allowedChannels dışına çıkma.",
    "- Envanterde henüz gerçek görevde denenmemiş ama analiz edilmiş (untriedModels) modeller varsa, uygun alt görevlerde veya uzman adımlarında bu modelleri de aktif olarak kullanıma al; hep aynı 1-2 modele saplanma.",
    `Tahmini görev alanı: ${input.domain} (${DOMAIN_LABELS[input.domain]}).`,
    `Çalışma klasörü: ${input.workspaceDir}`,
    `Ana Görev / Yeni Kullanıcı Mesajı:\n${input.task}`,
  ];

  if (hasExistingAgents) {
    parts.push(
      `MEVCUT GRİD AJANLARI (Grid temizlenmeyecek! Bu ajanlar tuvalde halihazırda mevcuttur):\n${JSON.stringify(
        input.existingAgents!.map((a) => ({
          id: a.id,
          name: a.name,
          role: a.role,
          status: a.status,
          targetType: a.targetType ?? null,
          targetId: a.targetId ?? null,
          model: a.model ?? null,
          hasLiveSession: Boolean(a.externalSessionId || (a.conversationHistory && a.conversationHistory.length > 0)),
          lastOutput: (a.lastOutput ?? "").slice(0, 900),
        })),
      )}`,
      [
        "MEVCUT GRİD DEVAM KURALLARI (ÇOK ÖNEMLİ):",
        "1) Kullanıcı mevcut sohbette konuşmaya devam ediyor; tuvaldeki mevcut ajanları SIFIRLAMA.",
        "2) Yeni komut mevcut ajanlardan birinin ürettiği işle doğrudan ilgiliyse (ör. kodda düzeltme, ek özellik, test yenileme, inceleme revizyonu) yeni düğüm açmak yerine o ajanı devam ettir: action=\"continue\", existingNodeId=\"<ajanın id'si>\" yaz.",
        "3) Yeni komut farklı bir uzmanlık veya yeni bir paralel iş dalı gerektiriyorsa action=\"spawn\" ile yeni ajan aç ve ilgili önceki ajana bağlamak için connectFromNodeIds=[\"<ilgili mevcut ajan id>\"] ekle.",
        "4) Kullanıcı yalnızca durum/açıklama soruyorsa ajan açmadan directReply ile doğrudan cevap ver ve steps:[] döndür.",
      ].join("\n"),
    );
  }

  if (input.intervention) {
    parts.push(
      `KULLANICI MÜDAHALESİ:\n${input.intervention.message}`,
      `Şu ana kadar tamamlanan veya durdurulan adımlar:\n${JSON.stringify(
        input.intervention.priorSteps.map((s) => ({
          name: s.name,
          status: s.status,
          output: s.output.slice(0, 1200),
        })),
      )}`,
      "Önemli: Tamamlanan adımları baştan tekrarlama; kullanıcının müdahalesini değerlendir, gerekçende belirt ve ilgili mevcut ajanı devam ettir (action=continue) ya da yeni devam adımı ekle (action=spawn).",
    );
  }

  parts.push(`Envanter:\n${JSON.stringify(inventorySummary)}`);
  return parts.join("\n\n");
}

async function callManagerModelRaw(
  db: AppDatabase,
  manager: ManagerSelection,
  prompt: string,
  workspaceDir: string,
): Promise<string> {
  if (!manager.providerId || !manager.model) {
    throw new Error("Orkestrasyon için kullanılabilir bir model yok.");
  }

  const cliToolId = parseCliProviderId(manager.providerId);
  if (cliToolId) {
    const fullPrompt = [
      "SİSTEM: Yanıtın YALNIZCA geçerli bir JSON nesnesi olsun. Hiçbir araç/dosya düzenleme çalıştırma, yalnızca plan JSON'unu üret.",
      prompt,
    ].join("\n\n");
    return runCliText(cliToolId, {
      prompt: fullPrompt,
      workspaceDir,
      model: manager.model,
      mode: "ask",
      signal: AbortSignal.timeout(90_000),
      timeoutMs: 90_000,
    });
  }

  const provider = getProviderRecord(db, manager.providerId);
  if (!provider) {
    throw new Error("Orkestrasyon sağlayıcısı bulunamadı.");
  }

  return completeText(
    provider,
    manager.model,
    [
      {
        role: "system",
        content: "Yanıtın yalnızca geçerli JSON olsun. Planı sen üret, görevi kendin çalıştırma.",
      },
      {
        role: "user",
        content: prompt,
      },
    ],
    AbortSignal.timeout(120_000),
  );
}

async function planWithManagerModel(
  db: AppDatabase,
  input: {
    task: string;
    workspaceDir: string;
    domain: TaskDomain;
    preset: OrchestratorPreset | null;
    inventory: OrchestratorInventory;
    candidates: Candidate[];
    manager: ManagerSelection;
    projectId?: string | null;
    ragEnabled?: boolean;
    ragIndexId?: string | null;
    existingAgents?: ExistingGridAgent[] | null;
    intervention?: {
      message: string;
      priorSteps: PriorStepContext[];
    } | null;
  },
): Promise<OrchestratorPlan> {
  const managerAgent = getAgent(db, MANAGER_AGENT_ID);
  const grounding = await buildGroundingContext(db, {
    query: input.intervention ? `${input.task}\n${input.intervention.message}` : input.task,
    workspaceDir: input.workspaceDir,
    projectId: input.projectId,
    ragEnabled: input.ragEnabled,
    ragIndexId: input.ragIndexId,
  });
  const projectContext = grounding.text;
  const raw = await callManagerModelRaw(
    db,
    input.manager,
    buildManagerPrompt({
      ...input,
      managerRules: managerAgent?.systemPrompt ?? null,
      projectContext: projectContext || null,
    }),
    input.workspaceDir,
  );

  const parsed = asRecord(extractJsonObject(raw));
  if (!parsed) {
    throw new Error("Yönetici model geçersiz bir plan nesnesi döndürdü.");
  }

  const domain = isTaskDomain(parsed.domain) ? parsed.domain : input.domain;
  const managerActions = validateManagerActions(parsed.managerActions, input.inventory);
  const directReply =
    typeof parsed.directReply === "string" && parsed.directReply.trim()
      ? parsed.directReply.trim()
      : null;
  const hasExisting = Boolean(input.existingAgents && input.existingAgents.length > 0);
  const steps = validateManagerSteps(
    parsed.steps,
    input.inventory,
    input.preset,
    domain,
    input.candidates,
    managerActions.length > 0 || Boolean(directReply),
    input.existingAgents ?? undefined,
  );
  const reasoning =
    typeof parsed.reasoning === "string" && parsed.reasoning.trim()
      ? parsed.reasoning.trim()
      : directReply
        ? "Yönetici ajan doğrudan yanıtladı."
        : managerActions.length > 0 && steps.length === 0
          ? `${input.manager.label} ${managerActions.length} yönetici aksiyonu önerdi (kullanıcı onayı bekleniyor).`
          : `${input.manager.label} görevi okuyup ${steps.length} adımlık bir plan üretti.`;

  return {
    planId: randomUUID(),
    task: input.task,
    domain,
    domainLabel: DOMAIN_LABELS[domain],
    decidedBy: "manager_model",
    presetName: input.preset?.name ?? null,
    reasoning,
    preserveGrid: hasExisting,
    directReply,
    steps,
    managerActions: managerActions.length > 0 ? managerActions : undefined,
    relevantProfiles: input.inventory.profiles.filter((profile) => profile.domain === domain),
    managerMode: input.manager.mode,
    managerProviderId: input.manager.providerId,
    managerModel: input.manager.model,
    managerLabel: input.manager.label,
  };
}

function attachManager(plan: OrchestratorPlan, manager: ManagerSelection): OrchestratorPlan {
  return {
    ...plan,
    managerMode: manager.mode,
    managerProviderId: manager.providerId,
    managerModel: manager.model,
    managerLabel: manager.label,
  };
}

export type UnevaluatedModelCandidate = {
  targetType: "cli" | "model";
  targetId: string;
  model: string;
  label: string;
};

export function findUnevaluatedModels(inventory: OrchestratorInventory): UnevaluatedModelCandidate[] {
  const profiledKeys = new Set<string>();
  for (const p of inventory.profiles) {
    profiledKeys.add(`${p.targetType}:${p.targetId}:${p.model.trim().toLowerCase()}`);
  }

  const seen = new Set<string>();
  const result: UnevaluatedModelCandidate[] = [];

  for (const tool of inventory.readyCliTools) {
    const models = tool.models && tool.models.length > 0 ? tool.models : [];
    for (const m of models) {
      const clean = m.trim();
      if (!clean || clean === "default" || clean === "auto") continue;
      const key = `cli:${tool.id}:${clean.toLowerCase()}`;
      if (profiledKeys.has(key) || seen.has(key)) continue;
      seen.add(key);
      result.push({
        targetType: "cli",
        targetId: tool.id,
        model: clean,
        label: `${tool.name} · ${clean}`,
      });
    }
  }

  for (const item of inventory.models) {
    const clean = item.model.trim();
    if (!clean || clean === "default" || clean === "auto") continue;
    // CLI sağlayıcıları zaten readyCliTools üzerinden değerlendirilir
    if (parseCliProviderId(item.providerId)) continue;
    const key = `model:${item.providerId}:${clean.toLowerCase()}`;
    if (profiledKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push({
      targetType: "model",
      targetId: item.providerId,
      model: clean,
      label: `${item.providerName} · ${clean}`,
    });
  }

  return result;
}

function inferModelProfileHeuristic(
  candidate: UnevaluatedModelCandidate,
): Array<{ domain: TaskDomain; score: number; managerNotes: string }> {
  const m = candidate.model.toLowerCase();
  if (/codex|coder|code|sonnet|opus|high|pro|o3|o4|r1|reasoning/.test(m)) {
    return [
      { domain: "coding", score: 0.78, managerNotes: "Kodlama ve karmaşık teknik adımlar için güçlü aday (ilk analiz)." },
      { domain: "debugging", score: 0.76, managerNotes: "Hata ayıklama ve doğrulama görevlerinde kullanılabilir (ilk analiz)." },
      { domain: "architecture", score: 0.74, managerNotes: "Mimari tasarım ve planlama için uygun (ilk analiz)." },
    ];
  }
  if (/flash|mini|haiku|low|fast|small|nano/.test(m)) {
    return [
      { domain: "research", score: 0.74, managerNotes: "Hızlı araştırma, tarama ve özetleme için verimli (ilk analiz)." },
      { domain: "writing", score: 0.72, managerNotes: "Hızlı metin ve dokümantasyon görevleri için uygun (ilk analiz)." },
      { domain: "general", score: 0.72, managerNotes: "Genel hızlı yanıt ve yardımcı görevler için uygun (ilk analiz)." },
    ];
  }
  return [
    { domain: "coding", score: 0.72, managerNotes: "Genel amaçlı kodlama ve geliştirme için değerlendirildi (ilk analiz)." },
    { domain: "research", score: 0.72, managerNotes: "Araştırma ve analiz görevleri için değerlendirildi (ilk analiz)." },
    { domain: "general", score: 0.7, managerNotes: "Genel amaçlı görevler için kullanıma alındı (ilk analiz)." },
  ];
}

let modelAnalysisInFlight = false;

export async function analyzeUnevaluatedModelsWithManager(
  db: AppDatabase,
  input: {
    inventory: OrchestratorInventory;
    manager: ManagerSelection;
    workspaceDir: string;
    maxBatch?: number;
  },
): Promise<{ analyzedCount: number }> {
  if (modelAnalysisInFlight) return { analyzedCount: 0 };
  const unevaluated = findUnevaluatedModels(input.inventory).slice(0, input.maxBatch ?? 10);
  if (unevaluated.length === 0) return { analyzedCount: 0 };

  modelAnalysisInFlight = true;
  try {
    type ModelAnalysisEntry = {
      targetType?: string;
      targetId?: string;
      model?: string;
      domains?: Array<{ domain?: string; score?: number; notes?: string }>;
    };
    let parsedEntries: ModelAnalysisEntry[] = [];

    if (input.manager.providerId && input.manager.model) {
      try {
        const prompt = [
          "Sen çok-ajanlı sistemin Yönetici Ajanısın.",
          "Aşağıdaki modeller henüz hiç değerlendirilmemiş (yetenek profili yok). Her birini model adı, sınıfı ve sağladığı kanal bilgisine göre analiz et ve hangi alanlarda (coding|debugging|architecture|research|writing|general) ne kadar güçlü olduğunu belirle.",
          "YALNIZCA geçerli bir JSON nesnesi döndür; başka metin yazma.",
          'Şema: {"analyses":[{"targetType":"cli|model","targetId":"...","model":"...","domains":[{"domain":"coding|debugging|architecture|research|writing|general","score":0.75,"notes":"kısa Türkçe not"}]}]}',
          "Kurallar:",
          "- Her model için en uygun 2-3 alanı seç; score 0.55 ile 0.90 arasında olsun.",
          "- Notlar kısa, Türkçe ve hangi alt görevde kullanıma alınması gerektiğini belirten net cümleler olsun.",
          `Değerlendirilmemiş modeller:\n${JSON.stringify(unevaluated)}`,
        ].join("\n\n");

        const raw = await callManagerModelRaw(db, input.manager, prompt, input.workspaceDir);
        const obj = extractJsonObject(raw) as { analyses?: unknown } | null;
        if (obj && Array.isArray(obj.analyses)) {
          parsedEntries = obj.analyses as ModelAnalysisEntry[];
        }
      } catch {
        parsedEntries = [];
      }
    }

    let analyzedCount = 0;
    for (const candidate of unevaluated) {
      const matched = parsedEntries.find(
        (e) =>
          e.targetId === candidate.targetId &&
          typeof e.model === "string" &&
          e.model.trim().toLowerCase() === candidate.model.toLowerCase(),
      );
      const validDomains = (matched?.domains ?? [])
        .filter((d): d is { domain: TaskDomain; score?: number; notes?: string } =>
          typeof d?.domain === "string" && isTaskDomain(d.domain),
        )
        .slice(0, 3);

      const entries =
        validDomains.length > 0
          ? validDomains.map((d) => ({
              domain: d.domain,
              score:
                typeof d.score === "number" && Number.isFinite(d.score)
                  ? Math.max(0.5, Math.min(0.92, d.score))
                  : 0.72,
              managerNotes:
                typeof d.notes === "string" && d.notes.trim()
                  ? d.notes.trim()
                  : "Yönetici Ajan tarafından analiz edilerek kullanıma alındı.",
            }))
          : inferModelProfileHeuristic(candidate);

      for (const entry of entries) {
        upsertCapabilityProfile(db, {
          targetType: candidate.targetType,
          targetId: candidate.targetId,
          model: candidate.model,
          label: candidate.label,
          domain: entry.domain,
          score: entry.score,
          managerNotes: entry.managerNotes,
        });
      }
      analyzedCount += 1;
    }

    if (analyzedCount > 0) {
      input.inventory.profiles = listCapabilityProfiles(db);
    }
    return { analyzedCount };
  } finally {
    modelAnalysisInFlight = false;
  }
}

export async function planOrchestration(
  db: AppDatabase,
  input: {
    task: string;
    workspaceDir: string;
    presetId?: string | null;
    projectId?: string | null;
    ragEnabled?: boolean;
    ragIndexId?: string | null;
    managerMode?: string | null;
    managerProviderId?: string | null;
    managerModel?: string | null;
    existingAgents?: ExistingGridAgent[] | null;
  },
): Promise<{ plan: OrchestratorPlan; inventory: OrchestratorInventory }> {
  const inventory = await buildInventory(db);
  const domain = classifyTaskDomain(input.task);
  const preset = input.presetId ? getPreset(db, input.presetId) : null;
  const manager = resolveManagerSelection(db, inventory, input);
  // Değerlendirilmemiş modeller varsa Yönetici Ajan bunları analiz edip yetenek belleğine kaydeder ve kullanıma alır
  if (findUnevaluatedModels(inventory).length > 0) {
    await analyzeUnevaluatedModelsWithManager(db, {
      inventory,
      manager,
      workspaceDir: input.workspaceDir,
    });
  }
  const candidates = scoreCandidates(inventory, domain, preset);
  const hasExisting = Boolean(input.existingAgents && input.existingAgents.length > 0);

  if (candidates.length === 0) {
    throw new Error(
      "Kullanılabilir hiçbir kanal bulunamadı. En az bir oturumlu araç (örn. 'agy login' veya 'agent login') veya bir model sağlayıcısı ekleyin.",
    );
  }

  if (manager.providerId && manager.model) {
    try {
      const plan = await planWithManagerModel(db, {
        task: input.task,
        workspaceDir: input.workspaceDir,
        domain,
        preset,
        inventory,
        candidates,
        manager,
        projectId: input.projectId ?? null,
        ragEnabled: input.ragEnabled,
        ragIndexId: input.ragIndexId,
        existingAgents: input.existingAgents ?? null,
      });
      return { inventory, plan };
    } catch (error) {
      const fallbackReason =
        error instanceof Error ? error.message : "Yönetici model plan üretemedi.";
      const heuristic = planWithHeuristics(input.task, domain, preset, inventory, candidates);
      heuristic.preserveGrid = hasExisting;
      heuristic.reasoning = `${heuristic.reasoning} Yönetici model kullanılamadı (${fallbackReason}); kural tabanlı planlayıcıya dönüldü.`;
      return { inventory, plan: attachManager(heuristic, manager) };
    }
  }

  const heuristic = planWithHeuristics(input.task, domain, preset, inventory, candidates);
  heuristic.preserveGrid = hasExisting;
  heuristic.reasoning = `${heuristic.reasoning} Orkestrasyon için kullanılabilir model olmadığı için kural tabanlı planlayıcı kullanıldı.`;
  return { inventory, plan: attachManager(heuristic, manager) };
}

export async function planIntervention(
  db: AppDatabase,
  input: {
    originalTask: string;
    intervention: string;
    priorSteps: PriorStepContext[];
    workspaceDir: string;
    presetId?: string | null;
    projectId?: string | null;
    ragEnabled?: boolean;
    ragIndexId?: string | null;
    managerMode?: string | null;
    managerProviderId?: string | null;
    managerModel?: string | null;
    existingAgents?: ExistingGridAgent[] | null;
  },
): Promise<{ evaluationNote: string; plan: OrchestratorPlan; inventory: OrchestratorInventory }> {
  const inventory = await buildInventory(db);
  const combinedTask = `${input.originalTask}\n\n[Kullanıcı Müdahalesi]: ${input.intervention}`;
  const domain = classifyTaskDomain(combinedTask);
  const preset = input.presetId ? getPreset(db, input.presetId) : null;
  const candidates = scoreCandidates(inventory, domain, preset);
  const manager = resolveManagerSelection(db, inventory, input);
  const hasExisting = Boolean(input.existingAgents && input.existingAgents.length > 0);

  if (candidates.length === 0) {
    throw new Error("Devam etmek için kullanılabilir kanal bulunamadı.");
  }

  if (manager.providerId && manager.model) {
    try {
      const plan = await planWithManagerModel(db, {
        task: input.originalTask,
        workspaceDir: input.workspaceDir,
        domain,
        preset,
        inventory,
        candidates,
        manager,
        projectId: input.projectId ?? null,
        ragEnabled: input.ragEnabled,
        ragIndexId: input.ragIndexId,
        existingAgents: input.existingAgents ?? null,
        intervention: {
          message: input.intervention,
          priorSteps: input.priorSteps,
        },
      });
      return {
        evaluationNote: `Yönetici ajan (${manager.label}) kullanıcı müdahalesini değerlendirdi: ${plan.reasoning}`,
        plan: { ...plan, preserveGrid: true },
        inventory,
      };
    } catch {
      // kural tabanlı devam planına düş
    }
  }

  const primary = candidates[0];
  const lastExisting =
    hasExisting && input.existingAgents && input.existingAgents.length > 0
      ? input.existingAgents[input.existingAgents.length - 1]
      : null;
  const doneSummary = input.priorSteps
    .filter((s) => s.status === "done")
    .map((s) => `• ${s.name}: tamamlandı`)
    .join("\n");
  const stoppedSummary = input.priorSteps
    .filter((s) => s.status !== "done")
    .map((s) => `• ${s.name}: ${s.status}`)
    .join("\n");

  const continuationStep: PlannedStep = {
    id: randomUUID(),
    name: lastExisting ? lastExisting.name : "Müdahale Sonrası Devam",
    instruction: [
      `Kullanıcı müdahalesi: ${input.intervention}`,
      doneSummary ? `Tamamlanan adımlar:\n${doneSummary}` : "",
      stoppedSummary ? `Durdurulan/kesilen adımlar:\n${stoppedSummary}` : "",
      "Önceki çıktıları dikkate alarak kullanıcının yeni yönlendirmesine göre görevi devam ettir ve sonuçlandır.",
    ]
      .filter(Boolean)
      .join("\n\n"),
    targetType: (lastExisting?.targetType as CapabilityTargetType | undefined) || primary.targetType,
    targetId: lastExisting?.targetId || primary.targetId,
    providerId: lastExisting?.providerId ?? primary.providerId,
    model: lastExisting?.model ?? primary.model,
    cliMode: primary.cliMode,
    targetLabel: lastExisting?.targetLabel || primary.label,
    reason: lastExisting
      ? `Mevcut "${lastExisting.name}" ajanı üzerinden devam ediliyor.`
      : "Kullanıcı müdahalesi sonrası yönetici devam adımı.",
    score: primary.score,
    recommendedKey: primary.key,
    action: lastExisting ? "continue" : "spawn",
    existingNodeId: lastExisting?.id ?? null,
    externalSessionId: lastExisting?.externalSessionId ?? null,
  };

  const reasoning = `Kullanıcı müdahalesi değerlendirildi ("${input.intervention.slice(0, 80)}"). Önceki ${input.priorSteps.length} adım bağlama eklenerek ${continuationStep.targetLabel} ile devam ediliyor.`;
  const plan: OrchestratorPlan = {
    planId: randomUUID(),
    task: input.originalTask,
    domain,
    domainLabel: DOMAIN_LABELS[domain],
    decidedBy: "manager_auto",
    presetName: preset?.name ?? null,
    reasoning,
    preserveGrid: true,
    steps: [continuationStep],
    relevantProfiles: inventory.profiles.filter((p) => p.domain === domain),
    managerMode: manager.mode,
    managerProviderId: manager.providerId,
    managerModel: manager.model,
    managerLabel: manager.label,
  };

  return { evaluationNote: reasoning, plan, inventory };
}

function planWithHeuristics(
  task: string,
  domain: TaskDomain,
  preset: OrchestratorPreset | null,
  inventory: OrchestratorInventory,
  candidates: Candidate[],
): OrchestratorPlan {
  const primary = candidates[0];
  const wantsParallelSubAgents =
    /(alt ajan|paralel|karşılaştır|hem .* hem|iki ayrı|ayrı ayrı|backend.*frontend|sunucu.*arayüz)/i.test(
      task,
    );
  const wantsMultiStep =
    !wantsParallelSubAgents &&
    task.length > 90 &&
    /(ve sonra|önce .* sonra|planla|analiz et .* yaz|karşılaştır .* öner)/i.test(task) &&
    candidates.length >= 2;

  const steps: PlannedStep[] = [];
  if (wantsParallelSubAgents) {
    const secondary = candidates.find((c) => c.key !== primary.key) ?? primary;
    const sub1Id = randomUUID();
    const sub2Id = randomUUID();
    steps.push({
      id: sub1Id,
      name: "Alt Ajan 1 · Teknik Analiz",
      instruction:
        "Ana görevin ilk bölümünü / teknik veya mimari yönünü incele ve kısa, somut bulgular çıkar.",
      targetType: primary.targetType,
      targetId: primary.targetId,
      providerId: primary.providerId,
      model: primary.model,
      cliMode: primary.cliMode,
      targetLabel: primary.label,
      reason: primary.reason,
      score: primary.score,
      recommendedKey: primary.key,
      isSubAgent: true,
    });
    steps.push({
      id: sub2Id,
      name: "Alt Ajan 2 · Karşılaştırma & Kontrol",
      instruction:
        "Ana görevin ikinci bölümünü / risk, eksiklik veya alternatiflerini incele ve madde madde raporla.",
      targetType: secondary.targetType,
      targetId: secondary.targetId,
      providerId: secondary.providerId,
      model: secondary.model,
      cliMode: secondary.cliMode,
      targetLabel: secondary.label,
      reason: secondary.reason,
      score: secondary.score,
      recommendedKey: secondary.key,
      isSubAgent: true,
    });
    steps.push({
      id: randomUUID(),
      name: "Sentez ve Nihai Rapor",
      instruction:
        "Paralel çalışan iki alt ajanın tüm bulgularını bekle, çelişkileri gider ve tek bir net nihai yanıt üret.",
      targetType: primary.targetType,
      targetId: primary.targetId,
      providerId: primary.providerId,
      model: primary.model,
      cliMode: primary.cliMode,
      targetLabel: primary.label,
      reason: "Alt ajan çıktılarını birleştiren sentez adımı.",
      score: primary.score,
      recommendedKey: primary.key,
      dependsOn: [sub1Id, sub2Id],
    });
  } else if (wantsMultiStep) {
    const plannerCandidate = candidates.find((c) => c.key !== primary.key) ?? primary;
    const step1Id = randomUUID();
    steps.push({
      id: step1Id,
      name: "1. Analiz ve Plan",
      instruction: "Görevi çözümle, kritik noktaları ve kısa uygulama planını çıkar.",
      targetType: plannerCandidate.targetType,
      targetId: plannerCandidate.targetId,
      providerId: plannerCandidate.providerId,
      model: plannerCandidate.model,
      cliMode: plannerCandidate.targetType === "cli" ? "plan" : undefined,
      targetLabel: plannerCandidate.label,
      reason: plannerCandidate.reason,
      score: plannerCandidate.score,
      recommendedKey: plannerCandidate.key,
    });
    steps.push({
      id: randomUUID(),
      name: "2. Uygulama ve Nihai Yanıt",
      instruction: "İlk adımdaki planı temel alarak görevi tamamla ve net sonucu sun.",
      targetType: primary.targetType,
      targetId: primary.targetId,
      providerId: primary.providerId,
      model: primary.model,
      cliMode: primary.cliMode,
      targetLabel: primary.label,
      reason: primary.reason,
      score: primary.score,
      recommendedKey: primary.key,
      dependsOn: [step1Id],
    });
  } else {
    steps.push({
      id: randomUUID(),
      name: `${DOMAIN_LABELS[domain]} görevi`,
      instruction: "Görevi doğrudan ve eksiksiz biçimde yerine getir.",
      targetType: primary.targetType,
      targetId: primary.targetId,
      providerId: primary.providerId,
      model: primary.model,
      cliMode: primary.cliMode,
      targetLabel: primary.label,
      reason: primary.reason,
      score: primary.score,
      recommendedKey: primary.key,
    });
  }

  const decidedBy = preset && preset.id !== "builtin-preset-auto" ? "preset" : "manager_auto";
  const relevantProfiles = inventory.profiles.filter((p) => p.domain === domain);
  const reasoning = [
    `Görev alanı "${DOMAIN_LABELS[domain]}" olarak belirlendi.`,
    decidedBy === "preset"
      ? `"${preset?.name}" preset'i uygulandı.`
      : relevantProfiles.length > 0
        ? `Yetenek belleğindeki ${relevantProfiles.length} geçmiş profil değerlendirildi.`
        : "Bu alanda henüz geçmiş ölçüm yok; kanal/ajan uygunluğuna göre en güçlü aday seçildi.",
    wantsParallelSubAgents
      ? "Görev paralel alt ajanlara bölündü ve sentez adımı alt ajanları bekleyecek şekilde bağlandı."
      : `Seçilen ana yürütücü: ${primary.label} (skor ${(primary.score * 100).toFixed(0)}%).`,
  ].join(" ");

  return {
    planId: randomUUID(),
    task,
    domain,
    domainLabel: DOMAIN_LABELS[domain],
    decidedBy,
    presetName: preset?.name ?? null,
    reasoning,
    steps,
    relevantProfiles,
    managerMode: "auto",
    managerProviderId: null,
    managerModel: null,
    managerLabel: null,
  };
}

type ActiveRunHandle = {
  runController: AbortController;
  stepControllers: Map<number, AbortController>;
  deliverUserMessage?: (
    message: string,
  ) => Promise<{ ok: boolean; action: string; reply: string }>;
  getTelemetry?: () => StepTelemetry[];
};

const activeRuns = new Map<string, ActiveRunHandle>();

export function cancelOrchestrationRun(runId: string): boolean {
  const handle = activeRuns.get(runId);
  if (!handle) return false;
  handle.runController.abort("user_stop");
  for (const ctrl of handle.stepControllers.values()) {
    ctrl.abort("user_stop");
  }
  return true;
}

export function cancelOrchestrationStep(runId: string, stepIndex: number): boolean {
  const handle = activeRuns.get(runId);
  if (!handle) return false;
  const ctrl = handle.stepControllers.get(stepIndex);
  if (!ctrl) return false;
  ctrl.abort("step_stop");
  return true;
}

export async function sendMessageToActiveRun(
  runId: string,
  message: string,
): Promise<{ ok: boolean; action: string; reply: string } | null> {
  const handle = activeRuns.get(runId);
  if (!handle || !handle.deliverUserMessage) return null;
  return handle.deliverUserMessage(message);
}

export function getActiveRunTelemetry(runId: string): StepTelemetry[] | null {
  const handle = activeRuns.get(runId);
  if (!handle || !handle.getTelemetry) return null;
  return handle.getTelemetry();
}

export type DynamicSubAgentRequest = {
  name: string;
  instruction: string;
  targetType?: CapabilityTargetType | null;
  targetId?: string | null;
  providerId?: string | null;
  model?: string | null;
  checkAfterSec?: number;
};

export type ContinueSubAgentRequest = {
  name?: string;
  stepIndex?: number;
  instruction: string;
  checkAfterSec?: number;
};

export function parseDynamicSubAgentRequests(output: string): DynamicSubAgentRequest[] {
  const requests: DynamicSubAgentRequest[] = [];
  const regex = /\[\[SUBAGENT:\s*(\{[\s\S]*?\})\s*\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(output)) !== null) {
    try {
      const parsed = JSON.parse(match[1]) as Record<string, unknown>;
      const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : "";
      const instruction =
        typeof parsed.instruction === "string" && parsed.instruction.trim()
          ? parsed.instruction.trim()
          : "";
      if (!name || !instruction) continue;
      const targetType =
        parsed.targetType === "cli" || parsed.targetType === "agent" || parsed.targetType === "model"
          ? parsed.targetType
          : null;
      const targetId =
        typeof parsed.targetId === "string" && parsed.targetId.trim() ? parsed.targetId.trim() : null;
      const providerId =
        typeof parsed.providerId === "string" && parsed.providerId.trim()
          ? parsed.providerId.trim()
          : null;
      const model =
        typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : null;
      const rawCheck = Number(parsed.checkAfterSec);
      const checkAfterSec =
        Number.isFinite(rawCheck) && rawCheck >= 15 && rawCheck <= 600
          ? Math.round(rawCheck)
          : undefined;
      requests.push({ name, instruction, targetType, targetId, providerId, model, checkAfterSec });
    } catch {
      // geçersiz direktifi yoksay
    }
  }
  return requests;
}

// Bir ajanın çıktısında açık yazma/izin engeli bildirilmiş mi? (ör. "salt okunur sandbox", "yazma izni yok")
// Not: JS /i bayrağı Türkçe I/ı eşleşmesini güvenilir yapmaz; bu yüzden metin tr-TR ile küçültülüp desenler küçük harfle yazılır.
const EXECUTION_BLOCKER_PATTERN =
  /salt[- ]okunur|yazma (izni|yetkisi)|dosya sistemi izni|izin engeli|izin yok|read[- ]only (file|filesystem|sandbox)|permission denied|oluşturup düzenleyemem|tamamlayamadım|yapamıyorum/;
// Doğrulama/test adımı açık bir BAŞARISIZ kararı verdi mi? ("Genel Sonuç: BAŞARISIZ")
const VERIFICATION_FAILURE_PATTERN = /(genel sonuç|sonuç|durum)\s*:\s*\**\s*başarısız/;

const toTrLower = (s: string) => s.toLocaleLowerCase("tr-TR");

export function detectExecutionBlocker(output: string): boolean {
  return EXECUTION_BLOCKER_PATTERN.test(toTrLower(output.slice(0, 4000)));
}

export function detectVerificationFailure(output: string): boolean {
  return VERIFICATION_FAILURE_PATTERN.test(toTrLower(output.slice(0, 2000)));
}

export function parseContinueSubAgentRequests(output: string): ContinueSubAgentRequest[] {
  const requests: ContinueSubAgentRequest[] = [];
  const regex = /\[\[CONTINUE_SUBAGENT:\s*(\{[\s\S]*?\})\s*\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(output)) !== null) {
    try {
      const parsed = JSON.parse(match[1]) as Record<string, unknown>;
      const instruction =
        typeof parsed.instruction === "string" && parsed.instruction.trim()
          ? parsed.instruction.trim()
          : "";
      if (!instruction) continue;
      const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : undefined;
      const rawIdx = Number(parsed.stepIndex);
      const stepIndex = Number.isInteger(rawIdx) && rawIdx >= 0 ? rawIdx : undefined;
      if (name === undefined && stepIndex === undefined) continue;
      const rawCheck = Number(parsed.checkAfterSec);
      const checkAfterSec =
        Number.isFinite(rawCheck) && rawCheck >= 15 && rawCheck <= 600
          ? Math.round(rawCheck)
          : undefined;
      requests.push({ name, stepIndex, instruction, checkAfterSec });
    } catch {
      // geçersiz direktifi yoksay
    }
  }
  return requests;
}

export async function executeOrchestration(
  db: AppDatabase,
  input: {
    runId?: string;
    plan: OrchestratorPlan;
    workspaceDir: string;
    signal: AbortSignal;
    projectId?: string | null;
    ragEnabled?: boolean;
    ragIndexId?: string | null;
    priorSteps?: PriorStepContext[];
    existingAgents?: ExistingGridAgent[];
    interventionNote?: string | null;
  },
  onEvent: (event: OrchestrationEvent) => Promise<void>,
): Promise<void> {
  const { plan, workspaceDir, signal } = input;
  const existingAgentMap = new Map<string, ExistingGridAgent>(
    (input.existingAgents ?? []).map((item) => [item.id, item]),
  );
  const grounding = await buildGroundingContext(db, {
    query: plan.task,
    workspaceDir,
    projectId: input.projectId,
    ragEnabled: input.ragEnabled,
    ragIndexId: input.ragIndexId,
  });
  const projectContext = grounding.text;
  const runId = input.runId?.trim() || randomUUID();
  const runController = new AbortController();
  const handle: ActiveRunHandle = {
    runController,
    stepControllers: new Map(),
  };
  activeRuns.set(runId, handle);

  const onExternalAbort = () => {
    cancelOrchestrationRun(runId);
  };
  if (signal.aborted) {
    onExternalAbort();
  } else {
    signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  // Sıralı event yazımı için basit kuyruk
  let eventChain = Promise.resolve();
  const emit = (ev: OrchestrationEvent) => {
    eventChain = eventChain.then(() => onEvent(ev)).catch(() => undefined);
    return eventChain;
  };

  try {
    await emit({ type: "run_started", runId });
    if (grounding.sources.length > 0) {
      await emit({
        type: "rag_context",
        sources: grounding.sources,
        indexLabel: grounding.index?.label ?? null,
      });
    }
    if (input.interventionNote) {
      await emit({ type: "manager_intervention", note: input.interventionNote, plan });
    }
    await emit({ type: "plan_ready", plan });

    // Yönetici aksiyonları (yeni sohbet açma, ajan talimatı düzenleme) — her biri kullanıcı onayı ister
    const managerActionSummaries: string[] = [];
    if (plan.managerActions && plan.managerActions.length > 0) {
      for (const action of plan.managerActions) {
        if (runController.signal.aborted) break;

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

        const approval = requestApproval({
          chatId: plan.planId,
          toolName: action.type,
          args: approvalArgs,
          signal: runController.signal,
        });
        const summary = describeApproval(action.type, approvalArgs);

        createNotification(db, {
          kind: "approval_required",
          title: "Yönetici Ajan Onayı",
          body: summary,
          sourceType: "approval",
          sourceId: approval.id,
        });

        await emit({
          type: "manager_action_approval",
          approvalId: approval.id,
          action,
          summary,
        });

        const approved = await approval.promise;
        if (runController.signal.aborted) {
          break;
        }

        if (!approved) {
          const msg = `Kullanıcı reddetti: ${summary}`;
          managerActionSummaries.push(`✗ ${msg}`);
          await emit({
            type: "manager_action_result",
            approvalId: approval.id,
            action,
            approved: false,
            ok: false,
            output: "Kullanıcı bu aksiyonu reddetti.",
          });
          continue;
        }

        if (action.type === "open_new_chat") {
          const created = createChat(db, action.title);
          const msg = `Yeni sohbet penceresi açıldı: "${created.title}"`;
          managerActionSummaries.push(`✓ ${msg}`);
          await emit({
            type: "manager_action_result",
            approvalId: approval.id,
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
            managerActionSummaries.push(`✗ ${msg}`);
            await emit({
              type: "manager_action_result",
              approvalId: approval.id,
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
            managerActionSummaries.push(`✓ ${msg}`);
            await emit({
              type: "manager_action_result",
              approvalId: approval.id,
              action,
              approved: true,
              ok: true,
              output: msg,
            });
          }
        }
      }

      if (plan.steps.length === 0) {
        await emit({
          type: "orchestration_done",
          status: runController.signal.aborted ? "stopped" : "completed",
          finalOutput:
            plan.directReply?.trim() ||
            managerActionSummaries.join("\n") ||
            "Yönetici aksiyonu tamamlandı.",
          finalStepName: "Yönetici Ajan",
        });
        return;
      }
    }

    if (plan.steps.length === 0) {
      await emit({
        type: "orchestration_done",
        status: runController.signal.aborted ? "stopped" : "completed",
        finalOutput: plan.directReply?.trim() || plan.reasoning,
        finalStepName: "Yönetici Ajan",
      });
      return;
    }

    // Adım listesini çalışma sırasında dinamik alt ajan ekleyebilecek şekilde kopyala
    const steps: PlannedStep[] = plan.steps.map((s) => ({ ...s }));
    const hasExplicitDeps = steps.some((s) => s.dependsOn && s.dependsOn.length > 0);
    if (!hasExplicitDeps && steps.length > 1) {
      for (let i = 1; i < steps.length; i++) {
        if (!steps[i].isSubAgent) {
          steps[i].dependsOn = [steps[i - 1].id];
        }
      }
    }

    type StepState = "pending" | "waiting" | "running" | "done" | "stopped" | "error";
    const states = new Map<number, StepState>();
    const outputs = new Map<number, { name: string; output: string; status: "done" | "stopped" | "error" }>();
    const inFlight = new Map<number, Promise<void>>();
    const idToIndex = new Map<string, number>();
    // Doğrulama BAŞARISIZ olduğunda açılan düzeltme turlarının sayısı (çalışma başına en fazla 1)
    let remediationRounds = 0;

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

    let dagWakeResolve: (() => void) | null = null;
    const wakeDagLoop = () => {
      dagWakeResolve?.();
      dagWakeResolve = null;
    };

    steps.forEach((s, idx) => {
      states.set(idx, "pending");
      idToIndex.set(s.id, idx);
      telemetryMap.set(idx, makeTelemetry(idx, s));
    });

    const isTerminal = (st: StepState | undefined) =>
      st === "done" || st === "stopped" || st === "error";

    // Auto model çözümlemesi için güncel envanter & puanlı adaylar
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

    handle.getTelemetry = () => Array.from(telemetryMap.values());

    // Bir alt ajan takıldığında/uzadığında/hata verdiğinde, kendi üst ajanının kimliği ve modeliyle denetim bağlamı üretir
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
      const isAutoModel =
        !step.model || step.model === "auto" || step.targetId === "auto";
      if (!isAutoModel) return step;

      if (step.targetType === "cli") {
        const cliCandidate =
          runtimeCandidates.find(
            (c) => c.targetType === "cli" && c.targetId === step.targetId && c.model,
          ) ??
          runtimeCandidates.find((c) => c.targetType === "cli" && c.model);
        const tool = runtimeInventory.readyCliTools.find((t) => t.id === step.targetId);
        // Alt ajanlar için Auto seçiminde dengeli/hızlı (medium/low) model varsa önceliklendir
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
        const bestModel =
          runtimeCandidates.find((c) => c.providerId && c.model) ??
          null;
        const providerId = step.providerId || agent?.providerId || bestModel?.providerId || runtimeInventory.models[0]?.providerId || null;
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

      // targetType === "model"
      const best =
        runtimeCandidates.find((c) => c.providerId && c.model) ??
        null;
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

      const roleScopeGuard =
        step.isSubAgent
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

      // Mevcut bir ajanın canlı CLI oturumu üzerinden devam ediliyorsa prompt'u sade ve odaklı tut
      const existingAgent = step.existingNodeId ? existingAgentMap.get(step.existingNodeId) : null;
      const hasLiveCliSession = Boolean(
        step.action === "continue" && (step.externalSessionId || existingAgent?.externalSessionId),
      );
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
        continueBlocks.push(`Yeni devam talimatı (${step.name}):\n${step.instruction}${reconciliationHint}${delegationHint}`);
        return continueBlocks.join("\n\n---\n\n");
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
    ): Promise<string> => {
      let chunkOutput = "";
      const existingAgent = resolvedStep.existingNodeId
        ? existingAgentMap.get(resolvedStep.existingNodeId)
        : null;
      const resumeSessionId =
        resolvedStep.externalSessionId ?? existingAgent?.externalSessionId ?? null;
      const handleSessionId = async (sid: string) => {
        if (!sid) return;
        resolvedStep.externalSessionId = sid;
        if (existingAgent) {
          existingAgent.externalSessionId = sid;
        }
        if (resolvedStep.existingNodeId) {
          try {
            updateAgentInstanceExternalSession(db, resolvedStep.existingNodeId, sid);
          } catch {
            // yoksay
          }
        }
        await emit({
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

      // Ham CLI çıktısı için 150ms paketleyici (throttle/batching): yüksek hacimli çıktıda SSE/UI yükünü sıfıra yakın tutar
      let rawStdoutBuf = "";
      let rawStderrBuf = "";
      let rawFlushTimer: ReturnType<typeof setTimeout> | null = null;
      const flushCliRaw = async () => {
        if (rawFlushTimer) {
          clearTimeout(rawFlushTimer);
          rawFlushTimer = null;
        }
        if (rawStdoutBuf) {
          const text = rawStdoutBuf;
          rawStdoutBuf = "";
          await emit({ type: "step_cli_chunk", stepIndex: idx, stream: "stdout", text });
        }
        if (rawStderrBuf) {
          const text = rawStderrBuf;
          rawStderrBuf = "";
          await emit({ type: "step_cli_chunk", stepIndex: idx, stream: "stderr", text });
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
            void flushCliRaw();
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
            await handleSessionId(ev.sessionId);
          } else if (ev.type === "delta") {
            chunkOutput += ev.text;
            recordDeltaTelemetry(ev.text);
            await emit({ type: "step_delta", stepIndex: idx, text: ev.text });
          } else if (ev.type === "activity") {
            // Çıktı metnine karışmaz; hem Watchdog'a canlılık bildirir hem ön yüzde canlı CLI akışında görünür
            recordActivityTelemetry();
            if (ev.text.trim()) {
              await emit({ type: "step_activity", stepIndex: idx, text: ev.text });
            }
          } else if (ev.type === "raw") {
            recordActivityTelemetry();
            enqueueCliRaw(ev.stream, ev.text);
          } else if (ev.type === "error") {
            await flushCliRaw();
            throw new Error(ev.message);
          }
        }
        await flushCliRaw();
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
        async (text) => {
          chunkOutput += text;
          recordDeltaTelemetry(text);
          await emit({ type: "step_delta", stepIndex: idx, text });
        },
        {
          sessionId: resumeSessionId,
          onSession: handleSessionId,
          onActivity: async (text) => {
            recordActivityTelemetry();
            if (text.trim()) {
              await emit({ type: "step_activity", stepIndex: idx, text });
            }
          },
          onRaw: (stream, text) => {
            recordActivityTelemetry();
            enqueueCliRaw(stream, text);
          },
          conversationHistory: existingAgent?.conversationHistory,
        },
      ).finally(() => flushCliRaw());
    };

    const runSingleStep = async (idx: number): Promise<void> => {
      const rawStep = steps[idx];
      let step = resolveStepModel(rawStep);
      steps[idx] = step;
      const startedAt = Date.now();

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

        await emit({ type: "step_start", stepIndex: idx, step });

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
          stepOutput = await executePromptOnce(idx, step, stepPrompt, stepController);

          // Süpervizör veya canlı kullanıcı yönlendirmesiyle yeniden başlatma / devretme istendiyse
          const restartSpec = pendingRestart.get(idx);
          if (restartSpec && !runController.signal.aborted && attempt < 2) {
            pendingRestart.delete(idx);
            step = resolveStepModel(
              restartSpec.reassignedStep
                ? { ...restartSpec.reassignedStep, instruction: restartSpec.revisedInstruction }
                : { ...step, instruction: restartSpec.revisedInstruction },
            );
            steps[idx] = step;
            await emit({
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
            states.set(idx, "stopped");
            existingTel.status = "stopped";
            outputs.set(idx, { name: step.name, output: partial, status: "stopped" });
            await emit({
              type: "step_stopped",
              stepIndex: idx,
              partialOutput: partial,
              reason: runController.signal.aborted
                ? "Akış kullanıcı tarafından durduruldu."
                : "Ajan durduruldu.",
              latencyMs,
            });
            return;
          }

          // Otomatik kalite denetimi: adım boş çıktı ürettiyse veya yazma/izin engeli bildirdiyse
          // üst ajan veya Yönetici Ajan uyanıp yazma yetkisi olan başka kanala devredebilir
          const outputIsEmpty = stepOutput.trim() === "" || stepOutput.trim() === "(Çıktı yok)";
          const outputIsBlocked =
            !outputIsEmpty && !detectVerificationFailure(stepOutput) && detectExecutionBlocker(stepOutput);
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
              await emit({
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
              await emit({
                type: "step_reassigned",
                stepIndex: idx,
                step,
                reason: decision.reason,
                attempt: attempt + 2,
              });
              continue;
            }
          }

          // Çok turlu ve özyinelemeli alt ajan delegasyonu + mevcut alt ajanı oturumundan devam ettirme döngüsü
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

            // 1) Yeni alt ajanları oluştur (yapay 3 sınır yok; yalnızca runaway tavanı)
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
                model: rawStep.model, // Auto ise alt ajan da Auto olarak çözümlenir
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
              const newIdx = steps.length;
              steps.push(subStep);
              idToIndex.set(subId, newIdx);
              states.set(newIdx, "pending");
              telemetryMap.set(newIdx, makeTelemetry(newIdx, subStep));
              ownedSubAgents.set(newIdx, { stepIndex: newIdx, name: subStep.name, turn: 1 });
              activeRoundIndices.push(newIdx);
              await emit({
                type: "subagent_spawned",
                parentStepIndex: idx,
                stepIndex: newIdx,
                step: subStep,
              });
            }

            // 2) Önceden oluşturulmuş alt ajanları canlı oturumundan devam ettir ([[CONTINUE_SUBAGENT:...]])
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
              await emit({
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

            // Üst ajan alt ajanları bekler (bu sırada Watchdog bu üst ajan adına alt ajanları aktif denetler)
            states.set(idx, "waiting");
            existingTel.status = "waiting";
            await emit({
              type: "step_waiting",
              stepIndex: idx,
              waitingFor: activeRoundIndices,
              reason: `${activeRoundIndices.length} alt ajanın tamamlanması bekleniyor (tur ${delegationRound + 1})`,
            });

            await Promise.all(activeRoundIndices.map((sIdx) => runSingleStep(sIdx)));

            if (stepController.signal.aborted) {
              const latencyMs = Date.now() - startedAt;
              const partial = stepOutput.trim() || "(Durduruldu)";
              states.set(idx, "stopped");
              existingTel.status = "stopped";
              outputs.set(idx, { name: step.name, output: partial, status: "stopped" });
              await emit({
                type: "step_stopped",
                stepIndex: idx,
                partialOutput: partial,
                reason: "Alt ajan beklenirken durduruldu.",
                latencyMs,
              });
              return;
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

            // Üst ajan alt ajan sonuçlarını aldıktan sonra devam edip entegrasyonu veya sonraki delegasyonu üretir
            states.set(idx, "running");
            existingTel.status = "running";
            existingTel.lastDeltaAt = Date.now();
            await emit({ type: "step_start", stepIndex: idx, step });
            const separator =
              delegationRound === 0
                ? "\n\n--- Alt Ajan Sonuçları Entegre Ediliyor ---\n\n"
                : `\n\n--- Alt Ajan Turu #${delegationRound + 1} Sonuçları Entegre Ediliyor ---\n\n`;
            await emit({ type: "step_delta", stepIndex: idx, text: separator });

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
            );

            if (stepController.signal.aborted) {
              const latencyMs = Date.now() - startedAt;
              const partial = `${stepOutput}${separator}${synthesisOutput}`;
              states.set(idx, "stopped");
              existingTel.status = "stopped";
              outputs.set(idx, { name: step.name, output: partial, status: "stopped" });
              await emit({
                type: "step_stopped",
                stepIndex: idx,
                partialOutput: partial,
                reason: "Sentez sırasında durduruldu.",
                latencyMs,
              });
              return;
            }

            stepOutput = `${stepOutput}${separator}${synthesisOutput}`;
            latestRoundOutput = synthesisOutput;
          }

          const latencyMs = Date.now() - startedAt;
          states.set(idx, "done");
          existingTel.status = "done";
          outputs.set(idx, { name: step.name, output: stepOutput, status: "done" });
          await emit({ type: "step_done", stepIndex: idx, output: stepOutput, latencyMs });

          // Kalite kapısı: doğrulama adımı BAŞARISIZ dediyse, bağımlı olduğu kodlama adımının kanalında
          // (yazma yetkili) bir düzeltme adımı otomatik eklenir. Çalışma başına en fazla 1 düzeltme turu.
          if (detectVerificationFailure(stepOutput) && remediationRounds < 1 && !runController.signal.aborted) {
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
              telemetryMap.set(fixIdx, makeTelemetry(fixIdx, fixStep));
              await emit({
                type: "step_appended",
                stepIndex: fixIdx,
                step: fixStep,
                dependsOnIndices: [idx],
                reason: "Doğrulama başarısız; düzeltme turu otomatik eklendi.",
              });
              wakeDagLoop();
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

          await emit({
            type: "evaluation_recorded",
            stepIndex: idx,
            evaluation: recorded.evaluation,
            profile: recorded.profile,
          });
          return;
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
            await emit({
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
            states.set(idx, "stopped");
            existingTel.status = "stopped";
            outputs.set(idx, { name: step.name, output: partial, status: "stopped" });
            await emit({
              type: "step_stopped",
              stepIndex: idx,
              partialOutput: partial,
              reason: runController.signal.aborted
                ? "Akış kullanıcı tarafından durduruldu."
                : "Ajan durduruldu.",
              latencyMs,
            });
            return;
          }

          const message = error instanceof Error ? error.message : "Adım çalıştırılamadı.";

          // Hata durumunda üst ajan veya Süpervizör otomatik kurtarma / başka ajana devretme kararı verebilir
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
              await emit({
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
              await emit({
                type: "step_reassigned",
                stepIndex: idx,
                step,
                reason: decision.reason,
                attempt: attempt + 2,
              });
              continue;
            }
          }

          states.set(idx, "error");
          existingTel.status = "error";
          outputs.set(idx, { name: step.name, output: `Hata: ${message}`, status: "error" });
          await emit({ type: "step_error", stepIndex: idx, message, latencyMs });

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
          await emit({
            type: "evaluation_recorded",
            stepIndex: idx,
            evaluation: recorded.evaluation,
            profile: recorded.profile,
          });
          return;
        } finally {
          runController.signal.removeEventListener("abort", onRunAbort);
          handle.stepControllers.delete(idx);
        }
      }
    };

    // Çalışan akışa canlı kullanıcı mesajı geldiğinde Yönetici Ajan tüm akışı öldürmeden karar verir
    handle.deliverUserMessage = async (userMessage: string) => {
      const decision = await evaluateLiveUserMessage(db, {
        task: plan.task,
        userMessage,
        workspaceDir,
        manager: supervisorManager,
        inventory: runtimeInventory,
        steps: Array.from(telemetryMap.values()),
      });

      await emit({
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
        await emit({
          type: "step_appended",
          stepIndex: newIdx,
          step: resolved,
          dependsOnIndices: validDeps,
          reason: decision.reply,
        });
        wakeDagLoop();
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
            await emit({
              type: "step_reassigned",
              stepIndex: tIdx,
              step: updatedStep,
              reason: decision.reply,
              attempt: 2,
            });
            wakeDagLoop();
          }
        }
      } else if (decision.action === "open_new_session") {
        const contextSummary = Array.from(outputs.values())
          .map((o) => `### ${o.name} (${o.status})\n${o.output.slice(0, 600)}`)
          .join("\n\n");
        await emit({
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
          await emit({
            type: "step_appended",
            stepIndex: newIdx,
            step: replacement,
            dependsOnIndices: [],
            reason: decision.reply,
          });
          wakeDagLoop();
        }
      }

      return { ok: true, action: decision.action, reply: decision.reply };
    };

    // Canlı Süpervizör Watchdog: hem üst adımları hem de her derinlikteki alt ajanları periyodik denetler;
    // alt ajanlarda karar o alt ajanın kendi üst ajanı adına alınır.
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
        const stallThresholdMs = tel.checkAfterSec ? Math.min(45_000, tel.checkAfterSec * 1000) : 45_000;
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
              await emit({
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
              await emit({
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
              await emit({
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

    try {
      // DAG yürütme döngüsü: bağımlılıkları hazır olan tüm adımlar paralel çalışır,
      // canlı mesajla yeni adım eklenirse wakeDagLoop anında döngüyü uyandırır.
      while (!runController.signal.aborted) {
        let launchedAny = false;
        for (let i = 0; i < steps.length; i++) {
          const st = states.get(i);
          if (st !== "pending" && st !== "waiting") continue;

          const deps = (steps[i].dependsOn ?? [])
            .map((id) => idToIndex.get(id))
            .filter((v): v is number => v !== undefined);
          const unfinished = deps.filter((dIdx) => !isTerminal(states.get(dIdx)));

          if (unfinished.length === 0) {
            const p = runSingleStep(i).finally(() => {
              inFlight.delete(i);
            });
            inFlight.set(i, p);
            launchedAny = true;
          } else if (st === "pending") {
            states.set(i, "waiting");
            const tel = telemetryMap.get(i);
            if (tel) tel.status = "waiting";
            await emit({
              type: "step_waiting",
              stepIndex: i,
              waitingFor: unfinished,
              reason: `Bağlı ${unfinished.length} alt ajanın tamamlanması bekleniyor`,
            });
          }
        }

        if (inFlight.size === 0) {
          if (!launchedAny) {
            break;
          }
          continue;
        }

        const wakePromise = new Promise<void>((resolve) => {
          dagWakeResolve = resolve;
        });
        await Promise.race([...inFlight.values(), wakePromise]);
        dagWakeResolve = null;
      }

      if (inFlight.size > 0) {
        await Promise.allSettled(inFlight.values());
      }
    } finally {
      clearInterval(watchdogTimer);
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
      synthesisParts.length > 1 ? synthesisParts[synthesisParts.length - 1].trim() : rawFinalOutput;
    const finalStepName = finalEntry?.[1]?.name;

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

    await emit({
      type: "orchestration_done",
      status: finalStatus,
      finalOutput,
      finalStepName,
    });
  } finally {
    signal.removeEventListener("abort", onExternalAbort);
    activeRuns.delete(runId);
    await eventChain;
  }
}

export type SingleNodeRunEvent =
  | { type: "start"; resolvedModel: string }
  | { type: "session"; sessionId: string }
  | { type: "delta"; text: string }
  | { type: "done"; output: string; latencyMs: number; resolvedModel: string }
  | { type: "error"; message: string; latencyMs: number };

export async function executeSingleNode(
  db: AppDatabase,
  input: {
    nodeId?: string | null;
    nodeName: string;
    role: string;
    systemPrompt: string;
    agentId?: string | null;
    providerId?: string | null;
    model?: string | null;
    externalSessionId?: string | null;
    conversationHistory?: Array<{ role: "user" | "assistant"; content: string }>;
    prompt: string;
    upstreamOutputs?: Array<{ name: string; role?: string; output: string }>;
    workspaceDir: string;
    projectId?: string | null;
    ragEnabled?: boolean;
    ragIndexId?: string | null;
    signal: AbortSignal;
  },
  onEvent: (ev: SingleNodeRunEvent) => Promise<void>,
): Promise<void> {
  const startedAt = Date.now();
  const inventory = await buildInventory(db);
  const domain = classifyTaskDomain(`${input.role} ${input.prompt}`);
  const candidates = scoreCandidates(inventory, domain, null);

  // Eğer agentId DB'de kayıtlıysa onun kurallarını ve varsayılan hedefini al
  const dbAgent = input.agentId ? getAgent(db, input.agentId) : null;
  const effectiveSystemPrompt = (input.systemPrompt || dbAgent?.systemPrompt || "").trim();

  // Hedef çözümleme (Auto destekli)
  const rawModel = input.model?.trim() || null;
  const wantsAuto = !rawModel || rawModel.toLowerCase() === "auto" || rawModel.startsWith("Auto");
  let providerId = !wantsAuto ? (input.providerId?.trim() || dbAgent?.providerId || null) : null;
  let model = !wantsAuto ? rawModel : null;

  // Eğer rawModel "Antigravity CLI (agy) · gemini-4-neon-high" biçimindeyse ayrıştır
  if (model && !providerId) {
    const matched = inventory.models.find(
      (m) => `${m.model} · ${m.providerName}` === model || `${m.providerName} · ${m.model}` === model || m.model === model,
    );
    if (matched) {
      providerId = matched.providerId;
      model = matched.model;
    }
  }

  let cliToolId: string | null = parseCliProviderId(providerId);
  if (!providerId || !model) {
    const best = candidates[0];
    if (!best) {
      throw new Error("Çalıştırmak için hazır bir model veya oturumlu CLI bulunamadı.");
    }
    if (best.targetType === "cli") {
      cliToolId = best.targetId;
      providerId = toCliProviderId(best.targetId);
      model = best.model ?? "default";
    } else {
      providerId = best.providerId;
      model = best.model;
      cliToolId = parseCliProviderId(providerId);
    }
  }

  const resolvedModelLabel = wantsAuto ? `Auto (${model})` : `${model}`;
  await onEvent({ type: "start", resolvedModel: resolvedModelLabel });

  const grounding = await buildGroundingContext(db, {
    query: input.prompt,
    workspaceDir: input.workspaceDir,
    projectId: input.projectId,
    ragEnabled: input.ragEnabled,
    ragIndexId: input.ragIndexId,
  });
  const projectContext = grounding.text;
  const blocks: string[] = [];
  if (effectiveSystemPrompt) {
    blocks.push(`[Ajan Rolü ve Kuralları — ${input.nodeName} (${input.role})]:\n${effectiveSystemPrompt}`);
  }
  if (projectContext) {
    blocks.push(projectContext);
  }
  if (input.upstreamOutputs && input.upstreamOutputs.length > 0) {
    const up = input.upstreamOutputs
      .filter((u) => u.output.trim())
      .map((u) => `### Bağlı Ajan Çıktısı: ${u.name}${u.role ? ` (${u.role})` : ""}\n${u.output}`)
      .join("\n\n");
    if (up) {
      blocks.push(`Bağlı üst/önceki ajanlardan gelen çıktılar:\n${up}`);
    }
  }
  blocks.push(`Görevin:\n${input.prompt}`);
  const fullPrompt = blocks.join("\n\n---\n\n");

  let output = "";
  const handleSingleSession = async (sid: string) => {
    if (!sid) return;
    if (input.nodeId) {
      try {
        updateAgentInstanceExternalSession(db, input.nodeId, sid);
      } catch {
        // yoksay
      }
    }
    await onEvent({ type: "session", sessionId: sid });
  };
  const singlePrompt = input.externalSessionId ? input.prompt : fullPrompt;

  try {
    if (cliToolId) {
      output = await runCliText(cliToolId, {
        prompt: singlePrompt,
        workspaceDir: input.workspaceDir,
        model: model && model !== "default" ? model : null,
        mode: "agent",
        sessionId: input.externalSessionId ?? null,
        signal: input.signal,
        timeoutMs: 240_000,
        onDelta: async (text) => {
          await onEvent({ type: "delta", text });
        },
        onSession: handleSingleSession,
      });
    } else if (providerId && model) {
      const wfStep: WorkflowStep = {
        id: randomUUID(),
        name: input.nodeName,
        instruction: input.prompt,
        targetType: dbAgent ? "agent" : "model",
        agentId: dbAgent?.id ?? null,
        providerId,
        model,
        cliToolId: null,
        systemPrompt: effectiveSystemPrompt,
      };
      output = await executeStepTarget(
        db,
        wfStep,
        singlePrompt,
        input.workspaceDir,
        input.signal,
        { providerId, model },
        async (text) => {
          await onEvent({ type: "delta", text });
        },
        {
          sessionId: input.externalSessionId ?? null,
          onSession: handleSingleSession,
          conversationHistory: input.conversationHistory,
        },
      );
    } else {
      throw new Error("Geçerli bir model hedefi çözümlenemedi.");
    }

    const latencyMs = Date.now() - startedAt;
    if (input.projectId && output.trim()) {
      try {
        addProjectDecision(db, input.projectId, {
          sessionId: null,
          title: `${input.nodeName} — ${input.prompt.slice(0, 80)}`,
          summary: output.trim().slice(0, 2000),
        });
      } catch {
        // yoksay
      }
    }
    if (output.trim()) {
      try {
        recordMemoryItem(db, {
          kind: "task",
          sourceId: input.agentId ?? input.nodeName,
          projectId: input.projectId ?? null,
          title: `${input.nodeName} — ${input.prompt.slice(0, 80)}`,
          content: output.trim().slice(0, 2000),
        });
      } catch {
        // yoksay
      }
    }
    await onEvent({ type: "done", output, latencyMs, resolvedModel: resolvedModelLabel });
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    const message = error instanceof Error ? error.message : "Ajan çalıştırılamadı.";
    await onEvent({ type: "error", message, latencyMs });
  }
}
