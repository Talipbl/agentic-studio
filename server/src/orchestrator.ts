import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { getAgent, listAgents, MANAGER_AGENT_ID, type AgentView } from "./agents.ts";
import {
  DOMAIN_LABELS,
  classifyTaskDomain,
  getPreset,
  isTaskDomain,
  listCapabilityProfiles,
  recordTaskEvaluation,
  type CapabilityProfile,
  type CapabilityTargetType,
  type OrchestratorPreset,
  type TaskDomain,
  type TaskEvaluation,
} from "./capabilities.ts";
import { completeText } from "./chat.ts";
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
};

export type ManagerMode = "auto" | "explicit";

export type ManagerSelection = {
  mode: ManagerMode;
  providerId: string | null;
  model: string | null;
  label: string | null;
};

export type OrchestratorPlan = {
  planId: string;
  task: string;
  domain: TaskDomain;
  domainLabel: string;
  decidedBy: "manager_auto" | "manager_model" | "preset" | "user_override";
  presetName: string | null;
  reasoning: string;
  steps: PlannedStep[];
  relevantProfiles: CapabilityProfile[];
  managerMode: ManagerMode;
  managerProviderId: string | null;
  managerModel: string | null;
  managerLabel: string | null;
};

export type OrchestrationEvent =
  | { type: "run_started"; runId: string }
  | { type: "manager_intervention"; note: string; plan: OrchestratorPlan }
  | { type: "plan_ready"; plan: OrchestratorPlan }
  | { type: "subagent_spawned"; parentStepIndex: number; stepIndex: number; step: PlannedStep }
  | { type: "step_waiting"; stepIndex: number; waitingFor: number[]; reason: string }
  | { type: "step_start"; stepIndex: number; step: PlannedStep }
  | { type: "step_delta"; stepIndex: number; text: string }
  | { type: "step_done"; stepIndex: number; output: string; latencyMs: number }
  | { type: "step_stopped"; stepIndex: number; partialOutput: string; reason: string; latencyMs: number }
  | { type: "step_error"; stepIndex: number; message: string; latencyMs: number }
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
        if (preset?.preferredChannel === "cli") score += 0.12;
        if (preset?.preferredCliToolId === tool.id) score += 0.18;
        const label = model ? `${tool.name} · ${model}` : tool.name;
        const reason = learned
          ? `Öğrenilmiş skor ${(learned.score * 100).toFixed(0)}% (${learned.successCount} başarılı). ${learned.managerNotes || prior.note}`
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
      if (preset?.preferredChannel === "model") score += 0.12;
      if (preset?.preferredProviderId === item.providerId && preset?.preferredModel === item.model) {
        score += 0.2;
      }

      const reason = learned
        ? `Öğrenilmiş skor ${(learned.score * 100).toFixed(0)}% (${learned.successCount} başarılı). ${learned.managerNotes || prior.note}`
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

const MAX_PLAN_STEPS = 6;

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

function validateManagerSteps(
  rawSteps: unknown,
  inventory: OrchestratorInventory,
  preset: OrchestratorPreset | null,
  domain: TaskDomain,
  candidates: Candidate[],
): PlannedStep[] {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new Error("Yönetici model boş bir adım listesi döndürdü.");
  }

  const allowed = new Set<CapabilityTargetType>(preset?.allowedChannels ?? ["cli", "agent", "model"]);
  const defaultModel = inventory.models[0] ?? null;
  const steps: PlannedStep[] = [];

  const idMap = new Map<string, string>();
  const rawDeps: Array<{ step: PlannedStep; deps: string[]; parentRaw: string | null }> = [];

  for (const raw of rawSteps.slice(0, MAX_PLAN_STEPS)) {
    const row = asRecord(raw);
    if (!row) continue;

    const targetType = row.targetType;
    if (targetType !== "cli" && targetType !== "agent" && targetType !== "model") {
      continue;
    }
    if (!allowed.has(targetType)) {
      continue;
    }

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

    const name = typeof row.name === "string" && row.name.trim() ? row.name.trim() : `Adım ${steps.length + 1}`;
    const instruction =
      typeof row.instruction === "string" && row.instruction.trim()
        ? row.instruction.trim()
        : "Görevi bu adımda ilerlet.";
    const reason =
      typeof row.reason === "string" && row.reason.trim()
        ? row.reason.trim()
        : "Yönetici model bu hedefi seçti.";
    const requestedTargetId = typeof row.targetId === "string" ? row.targetId.trim() : "";
    const rawRequestedModel =
      typeof row.model === "string" && row.model.trim() ? row.model.trim() : null;
    const wantsAutoModel = !rawRequestedModel || rawRequestedModel.toLowerCase() === "auto";
    const requestedModel = wantsAutoModel ? null : rawRequestedModel;
    const requestedProviderId =
      typeof row.providerId === "string" && row.providerId.trim() ? row.providerId.trim() : null;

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
        name,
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
        name,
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
        name,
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
      name,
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
    preset: input.preset
      ? {
          id: input.preset.id,
          name: input.preset.name,
          preferredChannel: input.preset.preferredChannel,
          allowedChannels: input.preset.allowedChannels,
        }
      : null,
  };

  const parts = [
    "Sen yerel bir çok ajanlı çalışma alanının yönetici modelisin.",
    ...(input.managerRules?.trim()
      ? [`Yönetici Ajan Özel Kuralları (Ajanlar penceresinden tanımlı):\n${input.managerRules.trim()}`]
      : []),
    ...(input.projectContext?.trim() ? [input.projectContext.trim()] : []),
    "Görevi oku, uygun adımları planla ve her adıma envanterdeki gerçek bir hedef ata.",
    "Yalnızca JSON döndür. Markdown veya açıklama yazma.",
    "JSON şeması:",
    '{"domain":"coding|debugging|architecture|research|writing|general","reasoning":"kısa gerekçe","steps":[{"id":"s1","name":"adım adı","instruction":"adıma özel talimat","targetType":"cli|agent|model","targetId":"cli veya ajan kimliği ya da sağlayıcı kimliği","providerId":"model/ajan için sağlayıcı kimliği veya null","model":"model adı veya null","cliMode":"agent|plan|ask","dependsOn":["s0"],"isSubAgent":false,"reason":"neden bu hedef"}]}',
    "Kurallar:",
    "- En fazla 6 adım kullan.",
    "- Bir adımda model seçimini çalışma zamanına bırakmak için \"model\": \"auto\" kullanabilirsin.",
    "- Görev birden fazla bağımsız inceleme/alt parça veya birbirini etkileyen paralel uzman kararları içeriyorsa paralel alt ajanlar oluştur (isSubAgent:true, dependsOn:[]) ve sonuçları uzlaştıran bir sentez/hakem adımı ekle (dependsOn:[\"s1\",\"s2\"]).",
    "- targetType=cli ise targetId hazır CLI kimliği olmalı.",
    "- targetType=agent ise targetId ajan kimliği olmalı.",
    "- targetType=model ise targetId ve providerId sağlayıcı kimliği, model ise listedeki model adı olmalı.",
    "- Preset allowedChannels dışına çıkma.",
    `Tahmini görev alanı: ${input.domain} (${DOMAIN_LABELS[input.domain]}).`,
    `Çalışma klasörü: ${input.workspaceDir}`,
    `Ana Görev:\n${input.task}`,
  ];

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
      "Önemli: Tamamlanan adımları baştan tekrarlama; kullanıcının müdahalesini değerlendir, gerekçende belirt ve kalan/yeni adımları planla.",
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
  const steps = validateManagerSteps(parsed.steps, input.inventory, input.preset, domain, input.candidates);
  const reasoning =
    typeof parsed.reasoning === "string" && parsed.reasoning.trim()
      ? parsed.reasoning.trim()
      : `${input.manager.label} görevi okuyup ${steps.length} adımlık bir plan üretti.`;

  return {
    planId: randomUUID(),
    task: input.task,
    domain,
    domainLabel: DOMAIN_LABELS[domain],
    decidedBy: "manager_model",
    presetName: input.preset?.name ?? null,
    reasoning,
    steps,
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
  },
): Promise<{ plan: OrchestratorPlan; inventory: OrchestratorInventory }> {
  const inventory = await buildInventory(db);
  const domain = classifyTaskDomain(input.task);
  const preset = input.presetId ? getPreset(db, input.presetId) : null;
  const candidates = scoreCandidates(inventory, domain, preset);
  const manager = resolveManagerSelection(db, inventory, input);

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
      });
      return { inventory, plan };
    } catch (error) {
      const fallbackReason =
        error instanceof Error ? error.message : "Yönetici model plan üretemedi.";
      const heuristic = planWithHeuristics(input.task, domain, preset, inventory, candidates);
      heuristic.reasoning = `${heuristic.reasoning} Yönetici model kullanılamadı (${fallbackReason}); kural tabanlı planlayıcıya dönüldü.`;
      return { inventory, plan: attachManager(heuristic, manager) };
    }
  }

  const heuristic = planWithHeuristics(input.task, domain, preset, inventory, candidates);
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
  },
): Promise<{ evaluationNote: string; plan: OrchestratorPlan; inventory: OrchestratorInventory }> {
  const inventory = await buildInventory(db);
  const combinedTask = `${input.originalTask}\n\n[Kullanıcı Müdahalesi]: ${input.intervention}`;
  const domain = classifyTaskDomain(combinedTask);
  const preset = input.presetId ? getPreset(db, input.presetId) : null;
  const candidates = scoreCandidates(inventory, domain, preset);
  const manager = resolveManagerSelection(db, inventory, input);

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
        intervention: {
          message: input.intervention,
          priorSteps: input.priorSteps,
        },
      });
      return {
        evaluationNote: `Yönetici ajan (${manager.label}) kullanıcı müdahalesini değerlendirdi: ${plan.reasoning}`,
        plan,
        inventory,
      };
    } catch {
      // kural tabanlı devam planına düş
    }
  }

  const primary = candidates[0];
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
    name: "Müdahale Sonrası Devam",
    instruction: [
      `Kullanıcı müdahalesi: ${input.intervention}`,
      doneSummary ? `Tamamlanan adımlar:\n${doneSummary}` : "",
      stoppedSummary ? `Durdurulan/kesilen adımlar:\n${stoppedSummary}` : "",
      "Önceki çıktıları dikkate alarak kullanıcının yeni yönlendirmesine göre görevi devam ettir ve sonuçlandır.",
    ]
      .filter(Boolean)
      .join("\n\n"),
    targetType: primary.targetType,
    targetId: primary.targetId,
    providerId: primary.providerId,
    model: primary.model,
    cliMode: primary.cliMode,
    targetLabel: primary.label,
    reason: "Kullanıcı müdahalesi sonrası yönetici devam adımı.",
    score: primary.score,
    recommendedKey: primary.key,
  };

  const reasoning = `Kullanıcı müdahalesi değerlendirildi ("${input.intervention.slice(0, 80)}"). Önceki ${input.priorSteps.length} adım bağlama eklenerek ${primary.label} ile devam ediliyor.`;
  const plan: OrchestratorPlan = {
    planId: randomUUID(),
    task: input.originalTask,
    domain,
    domainLabel: DOMAIN_LABELS[domain],
    decidedBy: "manager_auto",
    presetName: preset?.name ?? null,
    reasoning,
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

function parseDynamicSubAgentRequests(
  output: string,
): Array<{ name: string; instruction: string }> {
  const requests: Array<{ name: string; instruction: string }> = [];
  const regex = /\[\[SUBAGENT:\s*(\{[\s\S]*?\})\s*\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(output)) !== null) {
    try {
      const parsed = JSON.parse(match[1]) as { name?: unknown; instruction?: unknown };
      const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : "";
      const instruction =
        typeof parsed.instruction === "string" && parsed.instruction.trim()
          ? parsed.instruction.trim()
          : "";
      if (name && instruction) {
        requests.push({ name, instruction });
      }
    } catch {
      // geçersiz direktifi yoksay
    }
  }
  return requests.slice(0, 3);
}

export async function executeOrchestration(
  db: AppDatabase,
  input: {
    plan: OrchestratorPlan;
    workspaceDir: string;
    signal: AbortSignal;
    projectId?: string | null;
    ragEnabled?: boolean;
    ragIndexId?: string | null;
    priorSteps?: PriorStepContext[];
    interventionNote?: string | null;
  },
  onEvent: (event: OrchestrationEvent) => Promise<void>,
): Promise<void> {
  const { plan, workspaceDir, signal } = input;
  const grounding = await buildGroundingContext(db, {
    query: plan.task,
    workspaceDir,
    projectId: input.projectId,
    ragEnabled: input.ragEnabled,
    ragIndexId: input.ragIndexId,
  });
  const projectContext = grounding.text;
  const runId = randomUUID();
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

    steps.forEach((s, idx) => {
      states.set(idx, "pending");
      idToIndex.set(s.id, idx);
    });

    const isTerminal = (st: StepState | undefined) =>
      st === "done" || st === "stopped" || st === "error";

    // Auto model çözümlemesi için güncel envanter & puanlı adaylar
    const runtimeInventory = await buildInventory(db);
    const runtimeCandidates = scoreCandidates(runtimeInventory, plan.domain, null);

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

      const roleScopeGuard =
        step.isSubAgent
          ? `[Rol ve Kapsam]: Sen çok-ajanlı akıştaki "${step.name}" alt ajanısın. Orkestrasyon, diğer paralel ajanlar ve nihai sentez üst sistem tarafından yürütülür. Kendi içinden yeni alt ajan başlatma; YALNIZCA aşağıda sana verilen alt görevi doğrudan, kısa ve somut biçimde tamamla.`
          : steps.length > 1
            ? `[Rol ve Kapsam]: Sen çok-ajanlı akıştaki "${step.name}" adımısın. Diğer adımları üstlenme; YALNIZCA kendi adımının görevini tamamla.`
            : "";

      const delegationHint = !step.isSubAgent
        ? "\n\n[Alt Ajan Yeteneği]: Bu görevi kendi kararınla paralel alt görevlere bölmek istersen, yanıtında her alt ajan için şu biçimde en fazla 3 direktif yazabilirsin (kendi CLI içinden iç alt ajan başlatma, yalnızca bu direktifi kullan):\n[[SUBAGENT: {\"name\":\"Alt Ajan Adı\",\"instruction\":\"Alt ajanın yapacağı net iş\"}]]\nAlt ajan direktifi yazarsan sistem o alt ajanları paralel çalıştırıp bitmelerini bekler ve sonuçlarını sana geri vererek son kararını/kodunu tamamlamanı sağlar. Gerekmiyorsa direktif yazma, doğrudan yanıtla."
        : "";

      const reconciliationHint =
        upstreamIndices.length >= 2
          ? "\n\n[Birbirini Etkileyen Kararları Uzlaştırma]: Yukarıdaki paralel ajanlar aynı anda çalışıp birbirini etkileyen veya çelişen kararlar almış olabilir. Önce karar etkileşimlerini ve çelişkileri açıkça tespit et, ardından her çelişki için uzlaştırılmış nihai kararı ve gerekçesini belirt."
          : "";

      if (step.isSubAgent && contextBlocks.length === 0) {
        return [
          roleScopeGuard,
          `Sana verilen alt görev (${step.name}):\n${step.instruction}`,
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
          signal: stepController.signal,
        })) {
          if (ev.type === "delta") {
            chunkOutput += ev.text;
            await emit({ type: "step_delta", stepIndex: idx, text: ev.text });
          } else if (ev.type === "error") {
            throw new Error(ev.message);
          }
        }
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
          await emit({ type: "step_delta", stepIndex: idx, text });
        },
      );
    };

    const runSingleStep = async (idx: number): Promise<void> => {
      const rawStep = steps[idx];
      const step = resolveStepModel(rawStep);
      steps[idx] = step;
      const stepController = new AbortController();
      handle.stepControllers.set(idx, stepController);
      const onRunAbort = () => stepController.abort("run_stop");
      if (runController.signal.aborted) {
        stepController.abort("run_stop");
      } else {
        runController.signal.addEventListener("abort", onRunAbort, { once: true });
      }

      states.set(idx, "running");
      const startedAt = Date.now();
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

        if (stepController.signal.aborted) {
          const latencyMs = Date.now() - startedAt;
          const partial = stepOutput.trim() || "(Durduruldu — henüz çıktı üretilmedi)";
          states.set(idx, "stopped");
          outputs.set(idx, { name: step.name, output: partial, status: "stopped" });
          await emit({
            type: "step_stopped",
            stepIndex: idx,
            partialOutput: partial,
            reason: runController.signal.aborted
              ? "Akış kullanıcı tarafından durduruldu."
              : "Ajan kullanıcı tarafından durduruldu.",
            latencyMs,
          });
          return;
        }

        // Dinamik alt ajan isteği varsa grid'e ekle, paralel çalıştır, bekle ve üst ajanı devam ettir
        const dynamicRequests = !step.isSubAgent ? parseDynamicSubAgentRequests(stepOutput) : [];
        if (dynamicRequests.length > 0 && steps.length < MAX_PLAN_STEPS + 3) {
          const spawnedIndices: number[] = [];
          const baseChannelLabel = step.targetLabel.split(" · ")[0] || step.targetId;
          for (const req of dynamicRequests) {
            const subId = randomUUID();
            const subStep: PlannedStep = {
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
            };
            const newIdx = steps.length;
            steps.push(subStep);
            idToIndex.set(subId, newIdx);
            states.set(newIdx, "pending");
            spawnedIndices.push(newIdx);
            await emit({
              type: "subagent_spawned",
              parentStepIndex: idx,
              stepIndex: newIdx,
              step: subStep,
            });
          }

          // Üst ajan alt ajanları bekler
          states.set(idx, "waiting");
          await emit({
            type: "step_waiting",
            stepIndex: idx,
            waitingFor: spawnedIndices,
            reason: `${spawnedIndices.length} alt ajanın tamamlanması bekleniyor`,
          });

          await Promise.all(spawnedIndices.map((sIdx) => runSingleStep(sIdx)));

          if (stepController.signal.aborted) {
            const latencyMs = Date.now() - startedAt;
            const partial = stepOutput.trim() || "(Durduruldu)";
            states.set(idx, "stopped");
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

          const subSummary = spawnedIndices
            .map((sIdx) => {
              const out = outputs.get(sIdx);
              return out ? `### ${out.name} (${out.status})\n${out.output}` : "";
            })
            .filter(Boolean)
            .join("\n\n");

          // Üst ajan alt ajan sonuçlarını aldıktan sonra devam edip nihai entegrasyonu üretir
          states.set(idx, "running");
          await emit({ type: "step_start", stepIndex: idx, step });
          const separator = "\n\n--- Alt Ajan Sonuçları Entegre Ediliyor ---\n\n";
          await emit({ type: "step_delta", stepIndex: idx, text: separator });

          const synthesisPrompt = [
            `Ana görev:\n${plan.task}`,
            `Önceki delegasyon kararın:\n${stepOutput}`,
            `Kendi başlattığın alt ajanların sonuçları:\n${subSummary}`,
            `Şimdi alt ajanların tüm çıktılarını incele, aralarında birbirini etkileyen veya çelişen kararlar varsa uzlaştır ve bu adımın (${step.name}) eksiksiz nihai çıktısını üret. Yeni [[SUBAGENT:...]] direktifi yazma.`,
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
        }

        const latencyMs = Date.now() - startedAt;
        states.set(idx, "done");
        outputs.set(idx, { name: step.name, output: stepOutput, status: "done" });
        await emit({ type: "step_done", stepIndex: idx, output: stepOutput, latencyMs });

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
      } catch (error) {
        const latencyMs = Date.now() - startedAt;
        if (stepController.signal.aborted || runController.signal.aborted) {
          const partial = stepOutput.trim() || "(Durduruldu — kısmi çıktı yok)";
          states.set(idx, "stopped");
          outputs.set(idx, { name: step.name, output: partial, status: "stopped" });
          await emit({
            type: "step_stopped",
            stepIndex: idx,
            partialOutput: partial,
            reason: runController.signal.aborted
              ? "Akış kullanıcı tarafından durduruldu."
              : "Ajan kullanıcı tarafından durduruldu.",
            latencyMs,
          });
          return;
        }

        const message = error instanceof Error ? error.message : "Adım çalıştırılamadı.";
        states.set(idx, "error");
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
      } finally {
        runController.signal.removeEventListener("abort", onRunAbort);
        handle.stepControllers.delete(idx);
      }
    };

    // DAG yürütme döngüsü: bağımlılıkları hazır olan tüm adımlar paralel çalışır,
    // bağımlılığı bekleyen adımlar "waiting" durumuna geçip alt ajanları bekler.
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

      await Promise.race(inFlight.values());
    }

    if (inFlight.size > 0) {
      await Promise.allSettled(inFlight.values());
    }

    const allStates = Array.from(states.values());
    const hasError = allStates.includes("error");
    const wasStopped = runController.signal.aborted || allStates.includes("stopped");
    const sortedOutputs = Array.from(outputs.entries()).sort((a, b) => a[0] - b[0]);
    const primaryOutputs = sortedOutputs.filter(([idx]) => !steps[idx]?.isSubAgent);
    const finalEntry = (primaryOutputs.length > 0 ? primaryOutputs : sortedOutputs).pop();
    const rawFinalOutput = finalEntry?.[1]?.output ?? "";
    const synthesisMarker = "--- Alt Ajan Sonuçları Entegre Ediliyor ---";
    const finalOutput = rawFinalOutput.includes(synthesisMarker)
      ? rawFinalOutput.split(synthesisMarker).pop()!.trim()
      : rawFinalOutput;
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
  | { type: "delta"; text: string }
  | { type: "done"; output: string; latencyMs: number; resolvedModel: string }
  | { type: "error"; message: string; latencyMs: number };

export async function executeSingleNode(
  db: AppDatabase,
  input: {
    nodeName: string;
    role: string;
    systemPrompt: string;
    agentId?: string | null;
    providerId?: string | null;
    model?: string | null;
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
  try {
    if (cliToolId) {
      output = await runCliText(cliToolId, {
        prompt: fullPrompt,
        workspaceDir: input.workspaceDir,
        model: model && model !== "default" ? model : null,
        mode: "agent",
        signal: input.signal,
        timeoutMs: 240_000,
        onDelta: async (text) => {
          await onEvent({ type: "delta", text });
        },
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
        fullPrompt,
        input.workspaceDir,
        input.signal,
        { providerId, model },
        async (text) => {
          await onEvent({ type: "delta", text });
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
