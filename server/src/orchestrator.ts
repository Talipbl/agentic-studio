import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { listAgents, type AgentView } from "./agents.ts";
import {
  DOMAIN_LABELS,
  classifyTaskDomain,
  getPreset,
  listCapabilityProfiles,
  recordTaskEvaluation,
  type CapabilityProfile,
  type CapabilityTargetType,
  type OrchestratorPreset,
  type TaskDomain,
  type TaskEvaluation,
} from "./capabilities.ts";
import { getAdapter, getAllAdapterStatuses } from "./cli-adapters/registry.ts";
import type { CliRunMode, CliToolStatus } from "./cli-adapters/types.ts";
import { getProviderRecord, listModels, listProviders } from "./providers.ts";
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
};

export type OrchestratorPlan = {
  planId: string;
  task: string;
  domain: TaskDomain;
  domainLabel: string;
  decidedBy: "manager_auto" | "preset" | "user_override";
  presetName: string | null;
  reasoning: string;
  steps: PlannedStep[];
  relevantProfiles: CapabilityProfile[];
};

export type OrchestrationEvent =
  | { type: "plan_ready"; plan: OrchestratorPlan }
  | { type: "step_start"; stepIndex: number; step: PlannedStep }
  | { type: "step_delta"; stepIndex: number; text: string }
  | { type: "step_done"; stepIndex: number; output: string; latencyMs: number }
  | { type: "step_error"; stepIndex: number; message: string; latencyMs: number }
  | {
      type: "evaluation_recorded";
      stepIndex: number;
      evaluation: TaskEvaluation;
      profile: CapabilityProfile;
    }
  | { type: "orchestration_done"; status: "completed" | "failed"; finalOutput: string };

export async function buildInventory(db: AppDatabase): Promise<OrchestratorInventory> {
  const [cliTools, agents, profiles] = await Promise.all([
    getAllAdapterStatuses(),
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

  const models = modelResults.flatMap((res) => (res.status === "fulfilled" ? res.value : []));
  const readyCliTools = cliTools.filter((tool) => tool.state === "ready");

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

export async function planOrchestration(
  db: AppDatabase,
  input: {
    task: string;
    workspaceDir: string;
    presetId?: string | null;
  },
): Promise<{ plan: OrchestratorPlan; inventory: OrchestratorInventory }> {
  const inventory = await buildInventory(db);
  const domain = classifyTaskDomain(input.task);
  const preset = input.presetId ? getPreset(db, input.presetId) : null;
  const candidates = scoreCandidates(inventory, domain, preset);

  if (candidates.length === 0) {
    throw new Error(
      "Kullanılabilir hiçbir kanal bulunamadı. En az bir oturumlu araç (örn. 'agent login' ile Cursor CLI) veya bir model sağlayıcısı ekleyin.",
    );
  }

  const primary = candidates[0];
  const wantsMultiStep =
    input.task.length > 90 &&
    /(ve sonra|önce .* sonra|planla|analiz et .* yaz|karşılaştır .* öner)/i.test(input.task) &&
    candidates.length >= 2;

  const steps: PlannedStep[] = [];
  if (wantsMultiStep) {
    const plannerCandidate =
      candidates.find((c) => c.key !== primary.key) ?? primary;
    steps.push({
      id: randomUUID(),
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

  const decidedBy =
    preset && preset.id !== "builtin-preset-auto" ? "preset" : "manager_auto";
  const relevantProfiles = inventory.profiles.filter((p) => p.domain === domain);
  const reasoning = [
    `Görev alanı "${DOMAIN_LABELS[domain]}" olarak belirlendi.`,
    decidedBy === "preset"
      ? `"${preset?.name}" preset'i uygulandı.`
      : relevantProfiles.length > 0
        ? `Yetenek belleğindeki ${relevantProfiles.length} geçmiş profil değerlendirildi.`
        : "Bu alanda henüz geçmiş ölçüm yok; kanal/ajan uygunluğuna göre en güçlü aday seçildi.",
    `Seçilen ana yürütücü: ${primary.label} (skor ${(primary.score * 100).toFixed(0)}%).`,
  ].join(" ");

  return {
    inventory,
    plan: {
      planId: randomUUID(),
      task: input.task,
      domain,
      domainLabel: DOMAIN_LABELS[domain],
      decidedBy,
      presetName: preset?.name ?? null,
      reasoning,
      steps,
      relevantProfiles,
    },
  };
}

export async function executeOrchestration(
  db: AppDatabase,
  input: {
    plan: OrchestratorPlan;
    workspaceDir: string;
    signal: AbortSignal;
  },
  onEvent: (event: OrchestrationEvent) => Promise<void>,
): Promise<void> {
  const { plan, workspaceDir, signal } = input;
  await onEvent({ type: "plan_ready", plan });

  const outputs: Array<{ name: string; output: string }> = [];

  for (let i = 0; i < plan.steps.length; i++) {
    const step = plan.steps[i];
    const startedAt = Date.now();
    await onEvent({ type: "step_start", stepIndex: i, step });

    const stepPrompt =
      outputs.length === 0
        ? `${plan.task}\n\nYönlendirme: ${step.instruction}`
        : [
            `Ana görev:\n${plan.task}`,
            `Önceki adım çıktıları:\n${outputs.map((o) => `### ${o.name}\n${o.output}`).join("\n\n")}`,
            `Bu adımdaki görevin (${step.name}):\n${step.instruction}`,
          ].join("\n\n---\n\n");

    const currentKey = `${step.targetType}:${step.targetId}:${step.model ?? ""}`;
    const wasOverridden = Boolean(step.recommendedKey && currentKey !== step.recommendedKey);

    let stepOutput = "";
    try {
      if (step.targetType === "cli") {
        const adapter = getAdapter(step.targetId);
        if (!adapter) {
          throw new Error(`Oturumlu araç bulunamadı: ${step.targetId}`);
        }
        for await (const ev of adapter.run({
          prompt: stepPrompt,
          workspaceDir,
          model: step.model,
          mode: step.cliMode,
          signal,
        })) {
          if (ev.type === "delta") {
            stepOutput += ev.text;
            await onEvent({ type: "step_delta", stepIndex: i, text: ev.text });
          } else if (ev.type === "error") {
            throw new Error(ev.message);
          }
        }
        stepOutput = stepOutput.trim() || "(Çıktı yok)";
      } else {
        const wfStep: WorkflowStep = {
          id: step.id,
          name: step.name,
          instruction: step.instruction,
          targetType: step.targetType,
          agentId: step.targetType === "agent" ? step.targetId : null,
          providerId: step.providerId,
          model: step.model,
          cliToolId: null,
          systemPrompt: "",
        };
        stepOutput = await executeStepTarget(
          db,
          wfStep,
          stepPrompt,
          workspaceDir,
          signal,
          step.providerId && step.model
            ? { providerId: step.providerId, model: step.model }
            : null,
          async (text) => {
            await onEvent({ type: "step_delta", stepIndex: i, text });
          },
        );
      }

      const latencyMs = Date.now() - startedAt;
      outputs.push({ name: step.name, output: stepOutput });
      await onEvent({ type: "step_done", stepIndex: i, output: stepOutput, latencyMs });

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

      await onEvent({
        type: "evaluation_recorded",
        stepIndex: i,
        evaluation: recorded.evaluation,
        profile: recorded.profile,
      });
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      const latencyMs = Date.now() - startedAt;
      const message = error instanceof Error ? error.message : "Adım çalıştırılamadı.";
      await onEvent({ type: "step_error", stepIndex: i, message, latencyMs });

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
      await onEvent({
        type: "evaluation_recorded",
        stepIndex: i,
        evaluation: recorded.evaluation,
        profile: recorded.profile,
      });
      await onEvent({
        type: "orchestration_done",
        status: "failed",
        finalOutput: outputs[outputs.length - 1]?.output ?? "",
      });
      return;
    }
  }

  await onEvent({
    type: "orchestration_done",
    status: "completed",
    finalOutput: outputs[outputs.length - 1]?.output ?? "",
  });
}
