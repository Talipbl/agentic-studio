import type { AppDatabase } from "./db.ts";
import type { CapabilityTargetType } from "./capabilities.ts";
import type { CliRunMode } from "./cli-adapters/types.ts";
import type {
  ManagerSelection,
  OrchestratorInventory,
  PlannedStep,
} from "./orchestrator.ts";
import { completeText } from "./chat.ts";
import { parseCliProviderId, runCliText } from "./cli-adapters/registry.ts";
import { getProviderRecord } from "./providers.ts";

export type StepTelemetryStatus =
  | "pending"
  | "waiting"
  | "running"
  | "done"
  | "stopped"
  | "error";

export type StepTelemetry = {
  stepIndex: number;
  stepId: string;
  parentStepIndex?: number | null;
  depth: number;
  checkAfterSec?: number;
  name: string;
  targetLabel: string;
  targetType: CapabilityTargetType;
  targetId: string;
  providerId: string | null;
  model: string | null;
  instruction: string;
  status: StepTelemetryStatus;
  startedAt: number | null;
  lastDeltaAt: number | null;
  bytesStreamed: number;
  outputTail: string;
  recoveryCount: number;
  watchdogChecks: number;
  nextCheckAt: number;
};

export type WatchdogTrigger = "stall" | "long_run" | "empty_output" | "blocked_output" | "step_error";

export type WatchdogDecision =
  | { action: "wait"; reason: string; nextCheckSec: number }
  | { action: "revise_and_restart"; reason: string; revisedInstruction: string }
  | {
      action: "cancel_and_reassign";
      reason: string;
      revisedInstruction: string;
      newTargetType?: CapabilityTargetType;
      newTargetId?: string;
      newProviderId?: string | null;
      newModel?: string | null;
    }
  | { action: "abort_step"; reason: string };

export type LiveUserMessageDecision =
  | { action: "reply_only"; reply: string }
  | {
      action: "spawn_step";
      reply: string;
      name: string;
      instruction: string;
      targetType?: CapabilityTargetType;
      targetId?: string;
      providerId?: string | null;
      model?: string | null;
      dependsOnStepIndices?: number[];
    }
  | {
      action: "steer_step";
      reply: string;
      targetStepIndex: number;
      revisedInstruction: string;
      reassign?: boolean;
      newTargetType?: CapabilityTargetType;
      newTargetId?: string;
      newProviderId?: string | null;
      newModel?: string | null;
    }
  | {
      action: "open_new_session";
      reply: string;
      title: string;
      initialTask: string;
      autoStart: boolean;
    }
  | {
      action: "cancel_all_and_replan";
      reply: string;
      newTask: string;
    };

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    const direct = JSON.parse(cleaned) as unknown;
    if (direct && typeof direct === "object" && !Array.isArray(direct)) {
      return direct as Record<string, unknown>;
    }
  } catch {
    // aşağıda ilk { ... } bloğunu ara
  }
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function callSupervisorModel(
  db: AppDatabase,
  manager: ManagerSelection,
  prompt: string,
  workspaceDir: string,
  timeoutMs = 28_000,
): Promise<string> {
  if (!manager.providerId || !manager.model) {
    throw new Error("Süpervizör modeli hazır değil.");
  }

  const cliToolId = parseCliProviderId(manager.providerId);
  if (cliToolId) {
    return runCliText(cliToolId, {
      prompt: `SİSTEM: Yanıtın YALNIZCA geçerli bir JSON nesnesi olsun. Hiçbir araç/dosya düzenleme çalıştırma.\n\n${prompt}`,
      workspaceDir,
      model: manager.model,
      mode: "ask",
      signal: AbortSignal.timeout(timeoutMs),
      timeoutMs,
    });
  }

  const provider = getProviderRecord(db, manager.providerId);
  if (!provider) {
    throw new Error("Süpervizör sağlayıcısı bulunamadı.");
  }

  return completeText(
    provider,
    manager.model,
    [
      {
        role: "system",
        content: "Yanıtın yalnızca geçerli bir JSON nesnesi olsun. Açıklama veya markdown ekleme.",
      },
      { role: "user", content: prompt },
    ],
    AbortSignal.timeout(timeoutMs),
  );
}

function summarizeInventoryForSupervisor(inventory: OrchestratorInventory) {
  return {
    cliTools: inventory.readyCliTools.map((t) => ({
      id: t.id,
      name: t.name,
      models: (t.models ?? []).slice(0, 8),
    })),
    agents: inventory.agents.slice(0, 12).map((a) => ({
      id: a.id,
      name: a.name,
      role: a.role,
      providerId: a.providerId,
      model: a.model,
    })),
    models: inventory.models.slice(0, 16),
  };
}

export function resolveReassignedStepTarget(
  current: PlannedStep,
  inventory: OrchestratorInventory,
  requested: {
    targetType?: CapabilityTargetType;
    targetId?: string;
    providerId?: string | null;
    model?: string | null;
  },
  preferDifferent = true,
): PlannedStep {
  const sameAsCurrent = (tType: CapabilityTargetType, tId: string, model: string | null) =>
    current.targetType === tType && current.targetId === tId && (current.model ?? null) === model;

  // 1. Yönetici açıkça geçerli bir hedef verdiyse onu uygula
  if (requested.targetType === "cli" && requested.targetId) {
    const tool = inventory.readyCliTools.find((t) => t.id === requested.targetId);
    if (tool) {
      const model =
        requested.model && tool.models?.includes(requested.model)
          ? requested.model
          : (tool.models?.[0] ?? null);
      return {
        ...current,
        targetType: "cli",
        targetId: tool.id,
        providerId: null,
        model,
        cliMode: (current.cliMode ?? "agent") as CliRunMode,
        targetLabel: model ? `${tool.name} · ${model}` : `${tool.name} · Auto`,
        externalSessionId: null,
      };
    }
  }

  if (requested.targetType === "agent" && requested.targetId) {
    const agent = inventory.agents.find((a) => a.id === requested.targetId);
    if (agent) {
      const providerId = requested.providerId || agent.providerId || inventory.models[0]?.providerId || null;
      const model = requested.model || agent.model || inventory.models[0]?.model || null;
      return {
        ...current,
        targetType: "agent",
        targetId: agent.id,
        providerId,
        model,
        targetLabel: model ? `${agent.name} · ${model}` : `${agent.name} · Auto`,
        externalSessionId: null,
      };
    }
  }

  if (requested.targetType === "model") {
    const reqProvider = requested.providerId || requested.targetId || null;
    const match =
      (reqProvider && requested.model
        ? inventory.models.find((m) => m.providerId === reqProvider && m.model === requested.model)
        : undefined) ??
      (requested.model ? inventory.models.find((m) => m.model === requested.model) : undefined) ??
      (reqProvider ? inventory.models.find((m) => m.providerId === reqProvider) : undefined) ??
      null;
    if (match) {
      return {
        ...current,
        targetType: "model",
        targetId: match.providerId,
        providerId: match.providerId,
        model: match.model,
        targetLabel: `${match.model} · ${match.providerName}`,
        externalSessionId: null,
      };
    }
  }

  // 2. Alternatif hazır CLI aracı varsa ona geç
  if (preferDifferent) {
    const otherCli = inventory.readyCliTools.find((t) => !sameAsCurrent("cli", t.id, t.models?.[0] ?? null));
    if (otherCli) {
      const altModel =
        otherCli.models?.find((m) => m !== current.model) ?? otherCli.models?.[0] ?? null;
      return {
        ...current,
        targetType: "cli",
        targetId: otherCli.id,
        providerId: null,
        model: altModel,
        cliMode: (current.cliMode ?? "agent") as CliRunMode,
        targetLabel: altModel ? `${otherCli.name} · ${altModel}` : `${otherCli.name} · Auto`,
        externalSessionId: null,
      };
    }

    // Aynı CLI içinde farklı bir model dene
    if (current.targetType === "cli") {
      const sameCli = inventory.readyCliTools.find((t) => t.id === current.targetId);
      const altModel = sameCli?.models?.find((m) => m !== current.model) ?? null;
      if (sameCli && altModel) {
        return {
          ...current,
          model: altModel,
          targetLabel: `${sameCli.name} · ${altModel}`,
          externalSessionId: null,
        };
      }
    }

    // Alternatif model sağlayıcısı dene
    const altProviderModel = inventory.models.find(
      (m) => !sameAsCurrent("model", m.providerId, m.model),
    );
    if (altProviderModel) {
      return {
        ...current,
        targetType: "model",
        targetId: altProviderModel.providerId,
        providerId: altProviderModel.providerId,
        model: altProviderModel.model,
        targetLabel: `${altProviderModel.model} · ${altProviderModel.providerName}`,
        externalSessionId: null,
      };
    }
  }

  return { ...current, externalSessionId: null };
}

export async function evaluateRunningStepWatchdog(
  db: AppDatabase,
  input: {
    task: string;
    workspaceDir: string;
    manager: ManagerSelection;
    inventory: OrchestratorInventory;
    telemetry: StepTelemetry;
    trigger: WatchdogTrigger;
    errorDetail?: string | null;
    parentContext?: {
      name: string;
      instruction: string;
      supervisorSelection?: ManagerSelection | null;
    } | null;
  },
): Promise<WatchdogDecision> {
  const now = Date.now();
  const elapsedSec = input.telemetry.startedAt
    ? Math.max(1, Math.round((now - input.telemetry.startedAt) / 1000))
    : 0;
  const silentSec = input.telemetry.lastDeltaAt
    ? Math.max(0, Math.round((now - input.telemetry.lastDeltaAt) / 1000))
    : elapsedSec;
  const activeSupervisor =
    input.parentContext?.supervisorSelection?.providerId &&
    input.parentContext?.supervisorSelection?.model
      ? input.parentContext.supervisorSelection
      : input.manager;
  const supervisorRoleLine = input.parentContext
    ? `Sen "${input.parentContext.name}" üst ajanısın ve kendi başlattığın "${input.telemetry.name}" alt ajanını denetliyorsun.\nÜst ajan olarak kendi görevin: ${input.parentContext.instruction.slice(0, 700)}`
    : "Sen çalışan bir çok-ajanlı iş akışının canlı Süpervizör (Yönetici) Ajanısın.";

  const fallbackDecision = (): WatchdogDecision => {
    const actor = input.parentContext ? `"${input.parentContext.name}" üst ajanı` : "Yönetici ajan";
    if (input.trigger === "empty_output" || input.trigger === "blocked_output" || input.trigger === "step_error") {
      return {
        action: "cancel_and_reassign",
        reason:
          input.trigger === "empty_output"
            ? `${actor} boş çıktı tespit etti; alternatif kanal/model ile yeniden deneniyor.`
            : input.trigger === "blocked_output"
              ? `${actor} yazma/izin engeli bildirdi (${(input.errorDetail ?? "").slice(0, 90)}); yazma yetkisi olan kanal/model ile yeniden atanıyor.`
              : `${actor} hata tespit etti (${(input.errorDetail ?? "").slice(0, 90)}); alternatif kanal/model ile yeniden atanıyor.`,
        revisedInstruction: `${input.telemetry.instruction}\n\n[${actor} Denetim Notu]: Önceki deneme başarısız oldu/çıktı üretemedi. Lütfen doğrudan, net ve eksiksiz bir çıktı üret.`,
      };
    }
    if (silentSec >= 150 && input.telemetry.bytesStreamed === 0) {
      return {
        action: "cancel_and_reassign",
        reason: `${actor}: alt görev ${silentSec}s boyunca hiç çıktı üretmedi; başka bir kanal/modele devrediliyor.`,
        revisedInstruction: `${input.telemetry.instruction}\n\n[${actor} Denetim Notu]: Önceki çalışma uzun süre yanıt vermedi; görevi daha odaklı ve hızlı tamamla.`,
      };
    }
    return {
      action: "wait",
      reason: `${actor}: ajan çalışmaya devam ediyor (${elapsedSec}s, ${input.telemetry.bytesStreamed} bayt aktarıldı); bekleniyor.`,
      nextCheckSec: 60,
    };
  };

  if (!activeSupervisor.providerId || !activeSupervisor.model) {
    return fallbackDecision();
  }

  const prompt = [
    supervisorRoleLine,
    `Denetim tetikleyicisi: ${input.trigger}`,
    `Ana görev: ${input.task}`,
    `Denetlenen adım:\n${JSON.stringify({
      stepIndex: input.telemetry.stepIndex,
      name: input.telemetry.name,
      depth: input.telemetry.depth,
      targetType: input.telemetry.targetType,
      targetId: input.telemetry.targetId,
      model: input.telemetry.model,
      targetLabel: input.telemetry.targetLabel,
      elapsedSec,
      silentSec,
      bytesStreamed: input.telemetry.bytesStreamed,
      recoveryCount: input.telemetry.recoveryCount,
      watchdogChecks: input.telemetry.watchdogChecks,
      errorDetail: input.errorDetail ?? null,
      instruction: input.telemetry.instruction.slice(0, 900),
      liveOutputTail: input.telemetry.outputTail.slice(-1200),
    })}`,
    `Kullanılabilir alternatif kanallar:\n${JSON.stringify(summarizeInventoryForSupervisor(input.inventory))}`,
    "Karar ver ve YALNIZCA şu JSON şemalarından birini döndür:",
    '1) {"action":"wait","reason":"kısa gerekçe","nextCheckSec":60}',
    '2) {"action":"revise_and_restart","reason":"kısa gerekçe","revisedInstruction":"daha net yeni talimat"}',
    '3) {"action":"cancel_and_reassign","reason":"kısa gerekçe","revisedInstruction":"yeni ajana talimat","newTargetType":"cli|agent|model","newTargetId":"id","newProviderId":null,"newModel":"model veya null"}',
    '4) {"action":"abort_step","reason":"kısa gerekçe"}',
    "Kurallar:",
    "- Ajan aktif olarak çıktı üretiyorsa veya karmaşık kodlama/test yapıyorsa gereksiz yere iptal etme, 'wait' seç.",
    "- trigger 'empty_output' veya 'step_error' ise ya 'cancel_and_reassign' ya da 'revise_and_restart' seç.",
    "- trigger 'blocked_output' ise ajan yazma/izin engeli bildirmiştir: 'cancel_and_reassign' seç ve yeni kanalı yazma yetkisi olan (cli/agent) bir hedef olarak belirle; 'wait' seçme.",
    "- Ajan uzun süre (ör. >120s) 0 bayt ile tamamen takılmış görünüyorsa 'cancel_and_reassign' veya 'revise_and_restart' seç.",
  ].join("\n\n");

  try {
    const raw = await callSupervisorModel(db, activeSupervisor, prompt, input.workspaceDir, 25_000);
    const parsed = extractJsonObject(raw);
    if (!parsed) return fallbackDecision();

    const action = parsed.action;
    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim()
        ? parsed.reason.trim()
        : "Yönetici denetimi tamamlandı.";

    if (action === "wait") {
      const nextCheckSec =
        typeof parsed.nextCheckSec === "number" && Number.isFinite(parsed.nextCheckSec)
          ? Math.max(25, Math.min(180, Math.round(parsed.nextCheckSec)))
          : 60;
      return { action: "wait", reason, nextCheckSec };
    }
    if (action === "revise_and_restart") {
      const revisedInstruction =
        typeof parsed.revisedInstruction === "string" && parsed.revisedInstruction.trim()
          ? parsed.revisedInstruction.trim()
          : input.telemetry.instruction;
      return { action: "revise_and_restart", reason, revisedInstruction };
    }
    if (action === "cancel_and_reassign") {
      const revisedInstruction =
        typeof parsed.revisedInstruction === "string" && parsed.revisedInstruction.trim()
          ? parsed.revisedInstruction.trim()
          : input.telemetry.instruction;
      const newTargetType =
        parsed.newTargetType === "cli" ||
        parsed.newTargetType === "agent" ||
        parsed.newTargetType === "model"
          ? parsed.newTargetType
          : undefined;
      return {
        action: "cancel_and_reassign",
        reason,
        revisedInstruction,
        newTargetType,
        newTargetId: typeof parsed.newTargetId === "string" ? parsed.newTargetId.trim() : undefined,
        newProviderId:
          typeof parsed.newProviderId === "string" ? parsed.newProviderId.trim() : null,
        newModel: typeof parsed.newModel === "string" ? parsed.newModel.trim() : null,
      };
    }
    if (action === "abort_step") {
      return { action: "abort_step", reason };
    }
    return fallbackDecision();
  } catch {
    return fallbackDecision();
  }
}

export async function evaluateLiveUserMessage(
  db: AppDatabase,
  input: {
    task: string;
    userMessage: string;
    workspaceDir: string;
    manager: ManagerSelection;
    inventory: OrchestratorInventory;
    steps: StepTelemetry[];
  },
): Promise<LiveUserMessageDecision> {
  const now = Date.now();
  const stepSnapshot = input.steps.map((s) => ({
    stepIndex: s.stepIndex,
    name: s.name,
    status: s.status,
    targetLabel: s.targetLabel,
    elapsedSec: s.startedAt ? Math.round((now - s.startedAt) / 1000) : 0,
    bytesStreamed: s.bytesStreamed,
    outputTail: s.outputTail.slice(-500),
  }));

  const fallback = (): LiveUserMessageDecision => {
    const running = input.steps.find((s) => s.status === "running");
    if (running) {
      return {
        action: "spawn_step",
        reply: `Mesajınız alındı; çalışan "${running.name}" ajanını durdurmadan yeni bir paralel takip adımı eklendi.`,
        name: "Kullanıcı Takip Adımı",
        instruction: input.userMessage,
      };
    }
    return {
      action: "reply_only",
      reply: `Mesajınız alındı: "${input.userMessage}". Mevcut akış durumu izleniyor.`,
    };
  };

  if (!input.manager.providerId || !input.manager.model) {
    return fallback();
  }

  const prompt = [
    "Sen şu an aktif çalışan çok-ajanlı bir oturumun Yönetici Ajanısın.",
    "Kullanıcı, ajanlar çalışırken Görev Sohbeti'nden yeni bir mesaj gönderdi.",
    "ÖNEMLİ: Kullanıcı açıkça her şeyi durdurmanı istemedikçe çalışan ilgisiz ajanları iptal etme!",
    `Ana görev: ${input.task}`,
    `Kullanıcının yeni canlı mesajı:\n${input.userMessage}`,
    `Aktif tuvaldeki adımlar:\n${JSON.stringify(stepSnapshot)}`,
    `Kullanılabilir kanallar:\n${JSON.stringify(summarizeInventoryForSupervisor(input.inventory))}`,
    "YALNIZCA şu JSON şemalarından birini döndür:",
    '1) {"action":"reply_only","reply":"kullanıcıya doğrudan kısa yanıt"}',
    '2) {"action":"spawn_step","reply":"kısa bilgi","name":"Yeni Ajan Adı","instruction":"net görev","targetType":"cli|agent|model","targetId":"id","providerId":null,"model":"model veya null","dependsOnStepIndices":[]}',
    '3) {"action":"steer_step","reply":"kısa bilgi","targetStepIndex":0,"revisedInstruction":"güncellenmiş talimat","reassign":false,"newTargetType":"cli|agent|model","newTargetId":"id","newProviderId":null,"newModel":null}',
    '4) {"action":"open_new_session","reply":"kısa bilgi","title":"Yeni Sohbet Başlığı","initialTask":"yeni sohbette çalıştırılacak görev","autoStart":true}',
    '5) {"action":"cancel_all_and_replan","reply":"kısa bilgi","newTask":"tüm akışı durdurup yeniden başlatılacak görev"}',
  ].join("\n\n");

  try {
    const raw = await callSupervisorModel(db, input.manager, prompt, input.workspaceDir, 25_000);
    const parsed = extractJsonObject(raw);
    if (!parsed) return fallback();

    const reply =
      typeof parsed.reply === "string" && parsed.reply.trim()
        ? parsed.reply.trim()
        : "Yönetici ajan mesajınızı işledi.";

    if (parsed.action === "reply_only") {
      return { action: "reply_only", reply };
    }
    if (parsed.action === "spawn_step") {
      const targetType =
        parsed.targetType === "cli" || parsed.targetType === "agent" || parsed.targetType === "model"
          ? parsed.targetType
          : undefined;
      const deps = Array.isArray(parsed.dependsOnStepIndices)
        ? parsed.dependsOnStepIndices.filter((n): n is number => Number.isInteger(n) && n >= 0)
        : [];
      return {
        action: "spawn_step",
        reply,
        name:
          typeof parsed.name === "string" && parsed.name.trim()
            ? parsed.name.trim()
            : "Dinamik Takip Ajanı",
        instruction:
          typeof parsed.instruction === "string" && parsed.instruction.trim()
            ? parsed.instruction.trim()
            : input.userMessage,
        targetType,
        targetId: typeof parsed.targetId === "string" ? parsed.targetId.trim() : undefined,
        providerId: typeof parsed.providerId === "string" ? parsed.providerId.trim() : null,
        model: typeof parsed.model === "string" ? parsed.model.trim() : null,
        dependsOnStepIndices: deps,
      };
    }
    if (parsed.action === "steer_step") {
      const targetStepIndex =
        typeof parsed.targetStepIndex === "number" && Number.isInteger(parsed.targetStepIndex)
          ? parsed.targetStepIndex
          : (input.steps.find((s) => s.status === "running")?.stepIndex ?? 0);
      const newTargetType =
        parsed.newTargetType === "cli" ||
        parsed.newTargetType === "agent" ||
        parsed.newTargetType === "model"
          ? parsed.newTargetType
          : undefined;
      return {
        action: "steer_step",
        reply,
        targetStepIndex,
        revisedInstruction:
          typeof parsed.revisedInstruction === "string" && parsed.revisedInstruction.trim()
            ? parsed.revisedInstruction.trim()
            : input.userMessage,
        reassign: Boolean(parsed.reassign),
        newTargetType,
        newTargetId: typeof parsed.newTargetId === "string" ? parsed.newTargetId.trim() : undefined,
        newProviderId:
          typeof parsed.newProviderId === "string" ? parsed.newProviderId.trim() : null,
        newModel: typeof parsed.newModel === "string" ? parsed.newModel.trim() : null,
      };
    }
    if (parsed.action === "open_new_session") {
      return {
        action: "open_new_session",
        reply,
        title:
          typeof parsed.title === "string" && parsed.title.trim()
            ? parsed.title.trim()
            : input.userMessage.slice(0, 42),
        initialTask:
          typeof parsed.initialTask === "string" && parsed.initialTask.trim()
            ? parsed.initialTask.trim()
            : input.userMessage,
        autoStart: parsed.autoStart !== false,
      };
    }
    if (parsed.action === "cancel_all_and_replan") {
      return {
        action: "cancel_all_and_replan",
        reply,
        newTask:
          typeof parsed.newTask === "string" && parsed.newTask.trim()
            ? parsed.newTask.trim()
            : input.userMessage,
      };
    }
    return fallback();
  } catch {
    return fallback();
  }
}
