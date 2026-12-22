import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { getAgent, listAgents, MANAGER_AGENT_ID, type AgentView } from "./agents.ts";
import {
  DOMAIN_LABELS,
  classifyTaskDomain,
  getPreset,
  isTaskDomain,
  listCapabilityProfiles,
  upsertCapabilityProfile,
  type CapabilityProfile,
  type CapabilityTargetType,
  type OrchestratorPreset,
  type TaskDomain,
  type TaskEvaluation,
} from "./capabilities.ts";
import { completeText } from "./chat.ts";
import {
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
import { executeStepTarget, type WorkflowStep } from "./workflows.ts";
import {
  MAX_DELEGATION_ROUNDS,
  MAX_RUNAWAY_AGENTS,
  MAX_SUBAGENT_DEPTH,
  detectExecutionBlocker,
  detectVerificationFailure,
  parseContinueSubAgentRequests,
  parseDynamicSubAgentRequests,
  type ContinueSubAgentRequest,
  type DynamicSubAgentRequest,
} from "./orchestrator/parsers.ts";
import {
  cancelOrchestrationRun,
  cancelOrchestrationStep,
  getActiveRunTelemetry,
  sendMessageToActiveRun,
} from "./orchestrator/runtime-registry.ts";

export {
  MAX_DELEGATION_ROUNDS,
  MAX_RUNAWAY_AGENTS,
  MAX_SUBAGENT_DEPTH,
  cancelOrchestrationRun,
  cancelOrchestrationStep,
  detectExecutionBlocker,
  detectVerificationFailure,
  getActiveRunTelemetry,
  parseContinueSubAgentRequests,
  parseDynamicSubAgentRequests,
  sendMessageToActiveRun,
  type ContinueSubAgentRequest,
  type DynamicSubAgentRequest,
};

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
  | {
      type: "step_question_required";
      stepIndex: number;
      questionId: string;
      agentName: string;
      question: string;
      options: Array<{ id: string; label: string; description?: string }>;
      allowFreeText: boolean;
      expiresAt: string;
    }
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

export type ScoredCandidate = {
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

type Candidate = ScoredCandidate;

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

export type PresetCliStatus = {
  /** Preset bir CLI aracı tercih ediyor mu? */
  requested: boolean;
  /** Tercih edilen CLI aracı hazır (kurulu + oturum açık) mı? */
  ready: boolean;
  toolId: string | null;
  message: string | null;
};

export function presetCliStatus(
  inventory: OrchestratorInventory,
  preset: OrchestratorPreset | null,
): PresetCliStatus {
  const toolId = preset?.preferredCliToolId ?? null;
  if (!preset || preset.preferredChannel !== "cli" || !toolId) {
    return { requested: false, ready: false, toolId, message: null };
  }
  const ready = inventory.readyCliTools.some((t) => t.id === toolId);
  return {
    requested: true,
    ready,
    toolId,
    message: ready
      ? null
      : `"${preset.name}" preset'i ${toolId} CLI'ını tercih ediyor ancak bu araç hazır değil (kurulu değil veya oturum açılmamış); tercih uygulanamadı.`,
  };
}

export function scoreCandidates(
  inventory: OrchestratorInventory,
  domain: TaskDomain,
  preset: OrchestratorPreset | null,
): Candidate[] {
  const allowed = new Set<CapabilityTargetType>(
    preset?.allowedChannels ?? ["cli", "agent", "model"],
  );
  const candidates: Candidate[] = [];

  // "Tercih edilen CLI" hazırsa (preset.preferredChannel === "cli"), CLI adayları yalnızca o araçtan üretilir.
  // Hazır değilse tercih uygulanamaz; plan gerekçesi bunu açıkça belirtir (bkz. presetCliStatus).
  const preferredCliReady = presetCliStatus(inventory, preset).ready;
  const cliToolsForPreset =
    preferredCliReady && preset?.preferredChannel === "cli"
      ? inventory.readyCliTools.filter((t) => t.id === preset.preferredCliToolId)
      : inventory.readyCliTools;

  if (allowed.has("cli")) {
    for (const tool of cliToolsForPreset) {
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

function findInventoryModel(
  inventory: OrchestratorInventory,
  providerId: string | null | undefined,
  model: string | null | undefined,
): InventoryModel | null {
  if (!providerId || !model) return null;
  return inventory.models.find((item) => item.providerId === providerId && item.model === model) ?? null;
}

export function resolveManagerSelection(
  db: AppDatabase,
  inventory: OrchestratorInventory,
  input: {
    managerMode?: string | null;
    managerProviderId?: string | null;
    managerModel?: string | null;
    preset?: OrchestratorPreset | null;
  },
): ManagerSelection {
  const mode: ManagerMode = input.managerMode === "explicit" ? "explicit" : "auto";
  const allowCli = !input.preset || input.preset.allowedChannels.includes("cli");
  const eligibleModels = allowCli
    ? inventory.models
    : inventory.models.filter((item) => !item.providerId.startsWith("cli:"));

  if (mode === "explicit") {
    const selected = findInventoryModel(inventory, input.managerProviderId, input.managerModel);
    if (!selected) {
      throw new Error("Seçilen orkestrasyon modeli kullanılamıyor. Sağlayıcıyı ve modeli kontrol edin.");
    }
    if (!allowCli && selected.providerId.startsWith("cli:")) {
      throw new Error(
        "Seçilen orkestrasyon modeli aktif yönlendirme preset'i ile uyumlu değil (CLI kanalı kapalı).",
      );
    }
    return {
      mode,
      providerId: selected.providerId,
      model: selected.model,
      label: `${selected.model} · ${selected.providerName}`,
    };
  }

  const saved = getOrchestratorSettings(db);
  const savedModel =
    eligibleModels.find((item) => item.providerId === saved.providerId && item.model === saved.model) ??
    null;
  const fallback = savedModel ?? eligibleModels[0] ?? null;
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

    const sameExistingChannel = Boolean(
      matchedExisting &&
        matchedExisting.targetType === targetType &&
        matchedExisting.targetId === requestedTargetId,
    );
    const continuationMeta = matchedExisting
      ? {
          action: "continue" as const,
          existingNodeId: matchedExisting.id,
          externalSessionId: sameExistingChannel ? (matchedExisting.externalSessionId ?? null) : null,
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
  const manager = resolveManagerSelection(db, inventory, { ...input, preset });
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
  const manager = resolveManagerSelection(db, inventory, { ...input, preset });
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
  const cliStatus = presetCliStatus(inventory, preset);
  const reasoning = [
    `Görev alanı "${DOMAIN_LABELS[domain]}" olarak belirlendi.`,
    decidedBy === "preset"
      ? `"${preset?.name}" preset'i uygulandı.`
      : relevantProfiles.length > 0
        ? `Yetenek belleğindeki ${relevantProfiles.length} geçmiş profil değerlendirildi.`
        : "Bu alanda henüz geçmiş ölçüm yok; kanal/ajan uygunluğuna göre en güçlü aday seçildi.",
    cliStatus.message ?? "",
    wantsParallelSubAgents
      ? "Görev paralel alt ajanlara bölündü ve sentez adımı alt ajanları bekleyecek şekilde bağlandı."
      : `Seçilen ana yürütücü: ${primary.label} (skor ${(primary.score * 100).toFixed(0)}%).`,
  ].filter(Boolean).join(" ");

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
