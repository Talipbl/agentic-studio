import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { getAgent, type ToolName } from "./agents.ts";
import type { ChatImage } from "./attachments.ts";
import { askUser, type PendingQuestionView } from "./questions.ts";
import { streamCompletion, type ChatTurn } from "./chat.ts";
import { getAdapter, parseCliProviderId, runCliText } from "./cli-adapters/registry.ts";
import { HttpError, getProviderRecord, listProviders } from "./providers.ts";
import { executeTool, getToolDefinitions, isRiskyTool } from "./tools.ts";
import { runPostToolHooks, runPreToolHooks } from "./hooks/index.ts";

export type WorkflowMode = "sequential" | "team";
export type StepTargetType = "agent" | "model" | "cli";
export type StepCondition = "always" | "on_success" | "on_failure";
export type StepMapOver = "none" | "files" | "lines";

export type WorkflowStep = {
  id: string;
  name: string;
  instruction: string;
  targetType: StepTargetType;
  agentId: string | null;
  providerId: string | null;
  model: string | null;
  cliToolId: string | null;
  systemPrompt: string;
  condition?: StepCondition;
  maxLoops?: number;
  mapOver?: StepMapOver;
};

export type WorkflowView = {
  id: string;
  name: string;
  description: string;
  mode: WorkflowMode;
  steps: WorkflowStep[];
  createdAt: string;
  updatedAt: string;
};

type WorkflowRow = {
  id: string;
  name: string;
  description: string;
  mode: WorkflowMode;
  steps_json: string;
  created_at: string;
  updated_at: string;
};

function isMode(value: unknown): value is WorkflowMode {
  return value === "sequential" || value === "team";
}

function isTargetType(value: unknown): value is StepTargetType {
  return value === "agent" || value === "model" || value === "cli";
}

function isStepCondition(value: unknown): value is StepCondition {
  return value === "always" || value === "on_success" || value === "on_failure";
}

function isStepMapOver(value: unknown): value is StepMapOver {
  return value === "none" || value === "files" || value === "lines";
}

function parseSteps(json: string): WorkflowStep[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as WorkflowStep[]) : [];
  } catch {
    return [];
  }
}

function toWorkflow(row: WorkflowRow): WorkflowView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    mode: isMode(row.mode) ? row.mode : "sequential",
    steps: parseSteps(row.steps_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listWorkflows(db: AppDatabase): WorkflowView[] {
  const rows = db
    .prepare(
      `SELECT id, name, description, mode, steps_json, created_at, updated_at
       FROM workflows ORDER BY created_at ASC, rowid ASC`,
    )
    .all() as WorkflowRow[];
  return rows.map(toWorkflow);
}

export function getWorkflow(db: AppDatabase, id: string): WorkflowView | null {
  const row = db
    .prepare(
      `SELECT id, name, description, mode, steps_json, created_at, updated_at
       FROM workflows WHERE id = ?`,
    )
    .get(id) as WorkflowRow | undefined;
  return row ? toWorkflow(row) : null;
}

function normalizeStep(raw: unknown, index: number): WorkflowStep {
  if (!raw || typeof raw !== "object") {
    throw new HttpError(400, `Adım #${index + 1} geçersiz.`);
  }
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : `Adım ${index + 1}`;
  const instruction = typeof obj.instruction === "string" ? obj.instruction.trim() : "";
  const targetType = obj.targetType;
  if (!isTargetType(targetType)) {
    throw new HttpError(400, `Adım "${name}" için geçersiz hedef türü.`);
  }

  const agentId = typeof obj.agentId === "string" && obj.agentId.trim() ? obj.agentId.trim() : null;
  const providerId =
    typeof obj.providerId === "string" && obj.providerId.trim() ? obj.providerId.trim() : null;
  const model = typeof obj.model === "string" && obj.model.trim() ? obj.model.trim() : null;
  const cliToolId =
    typeof obj.cliToolId === "string" && obj.cliToolId.trim() ? obj.cliToolId.trim() : null;
  const systemPrompt = typeof obj.systemPrompt === "string" ? obj.systemPrompt.trim() : "";

  if (targetType === "agent" && !agentId) {
    throw new HttpError(400, `Adım "${name}" için bir ajan seçilmelidir.`);
  }
  if (targetType === "model" && (!providerId || !model)) {
    throw new HttpError(400, `Adım "${name}" için sağlayıcı ve model seçilmelidir.`);
  }
  if (targetType === "cli" && !cliToolId) {
    throw new HttpError(400, `Adım "${name}" için bir oturumlu araç seçilmelidir.`);
  }

  const condition: StepCondition = isStepCondition(obj.condition) ? obj.condition : "always";
  const rawLoops = typeof obj.maxLoops === "number" ? Math.floor(obj.maxLoops) : 1;
  const maxLoops = Number.isFinite(rawLoops) ? Math.min(Math.max(rawLoops, 1), 10) : 1;
  const mapOver: StepMapOver = isStepMapOver(obj.mapOver) ? obj.mapOver : "none";

  return {
    id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : randomUUID(),
    name,
    instruction,
    targetType,
    agentId: targetType === "agent" ? agentId : null,
    providerId: targetType === "cli" ? null : providerId,
    model: targetType === "cli" ? null : model,
    cliToolId: targetType === "cli" ? cliToolId : null,
    systemPrompt,
    condition,
    maxLoops,
    mapOver,
  };
}

export type WorkflowInput = {
  name?: unknown;
  description?: unknown;
  mode?: unknown;
  steps?: unknown;
};

function validateWorkflowInput(input: WorkflowInput) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) {
    throw new HttpError(400, "İş akışı adı gereklidir.");
  }
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const mode: WorkflowMode = input.mode === undefined ? "sequential" : isMode(input.mode) ? input.mode : (() => {
    throw new HttpError(400, "Geçersiz akış kipi (sequential veya team olmalıdır).");
  })();

  if (!Array.isArray(input.steps) || input.steps.length === 0) {
    throw new HttpError(400, "En az bir akış adımı gereklidir.");
  }
  const steps = input.steps.map((step, index) => normalizeStep(step, index));
  if (mode === "team" && steps.length < 3) {
    throw new HttpError(400, "Takım kipinde 1 yönetici ve en az 2 uzman adım gereklidir.");
  }

  return { name, description, mode, steps };
}

export function createWorkflow(db: AppDatabase, input: WorkflowInput): WorkflowView {
  const data = validateWorkflowInput(input);
  const id = randomUUID();
  db.prepare(
    `INSERT INTO workflows (id, name, description, mode, steps_json)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(id, data.name, data.description, data.mode, JSON.stringify(data.steps));
  return getWorkflow(db, id)!;
}

export function updateWorkflow(db: AppDatabase, id: string, input: WorkflowInput): WorkflowView | null {
  if (!getWorkflow(db, id)) {
    return null;
  }
  const data = validateWorkflowInput(input);
  db.prepare(
    `UPDATE workflows
     SET name = ?, description = ?, mode = ?, steps_json = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(data.name, data.description, data.mode, JSON.stringify(data.steps), id);
  return getWorkflow(db, id);
}

export function deleteWorkflow(db: AppDatabase, id: string): boolean {
  const result = db.prepare("DELETE FROM workflows WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}

export function describeStepTarget(db: AppDatabase, step: WorkflowStep): string {
  if (step.targetType === "cli") {
    const adapter = step.cliToolId ? getAdapter(step.cliToolId) : null;
    return `Oturumlu araç: ${adapter?.name ?? step.cliToolId ?? "?"}`;
  }
  if (step.targetType === "agent") {
    const agent = step.agentId ? getAgent(db, step.agentId) : null;
    const modelLabel = step.model || agent?.model;
    return `Ajan: ${agent?.name ?? step.agentId ?? "?"}${modelLabel ? ` (${modelLabel})` : ""}`;
  }
  return `Model: ${step.model ?? "?"}`;
}

export type FallbackModel = { providerId: string; model: string } | null;

export type StepSessionOptions = {
  sessionId?: string | null;
  onSession?: (sessionId: string) => Promise<void> | void;
  onActivity?: (text: string) => Promise<void> | void;
  onRaw?: (stream: "stdout" | "stderr", text: string) => Promise<void> | void;
  onQuestion?: (view: PendingQuestionView) => Promise<void> | void;
  questionContext?: { chatId?: string | null; runId?: string | null; agentName?: string };
  conversationHistory?: Array<{ role: "user" | "assistant"; content: string }>;
};

// Tek bir akış adımını hedef türüne göre (ajan / model / oturumlu araç) çalıştırır.
export async function executeStepTarget(
  db: AppDatabase,
  step: WorkflowStep,
  prompt: string,
  workspaceDir: string,
  signal: AbortSignal,
  fallbackModel: FallbackModel,
  onDelta: (text: string) => Promise<void> | void,
  sessionOptions?: StepSessionOptions,
): Promise<string> {
  if (step.targetType === "cli") {
    const adapter = step.cliToolId ? getAdapter(step.cliToolId) : null;
    if (!adapter) {
      throw new Error(`Oturumlu araç bulunamadı: ${step.cliToolId ?? "?"}`);
    }
    let output = "";
    for await (const event of adapter.run({
      prompt,
      workspaceDir,
      signal,
      sessionId: sessionOptions?.sessionId ?? null,
    })) {
      if (event.type === "session") {
        await sessionOptions?.onSession?.(event.sessionId);
      } else if (event.type === "delta") {
        output += event.text;
        await onDelta(event.text);
      } else if (event.type === "activity") {
        await sessionOptions?.onActivity?.(event.text);
      } else if (event.type === "raw") {
        await sessionOptions?.onRaw?.(event.stream, event.text);
      } else if (event.type === "error") {
        throw new Error(event.message);
      }
    }
    return output.trim() || "(Çıktı yok)";
  }

  let providerId = step.providerId;
  let model = step.model;
  let systemPrompt = step.systemPrompt;
  let safeTools: ToolName[] = [];

  if (step.targetType === "agent") {
    const agent = step.agentId ? getAgent(db, step.agentId) : null;
    if (!agent) {
      throw new Error(`Ajan bulunamadı: ${step.agentId ?? "?"}`);
    }
    providerId = providerId || agent.providerId;
    model = model || agent.model;
    systemPrompt = [agent.systemPrompt, systemPrompt].filter(Boolean).join("\n\n");
    // Akış içinde onaysız yalnızca salt-okunur araçlara izin verilir.
    safeTools = agent.tools.filter((tool) => !isRiskyTool(tool));
  }

  if (!providerId || !model) {
    if (fallbackModel) {
      providerId = fallbackModel.providerId;
      model = fallbackModel.model;
    } else {
      const firstProvider = listProviders(db)[0];
      if (!firstProvider) {
        throw new Error(`Adım "${step.name}" için seçili model veya sağlayıcı yok.`);
      }
      throw new Error(`Adım "${step.name}" için varsayılan model seçilmelidir.`);
    }
  }

  const cliToolFromProvider = parseCliProviderId(providerId);
  if (cliToolFromProvider) {
    const fullPrompt =
      !sessionOptions?.sessionId && systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
    const text = await runCliText(cliToolFromProvider, {
      prompt: fullPrompt,
      workspaceDir,
      model,
      sessionId: sessionOptions?.sessionId ?? null,
      signal,
      onDelta,
      onActivity: sessionOptions?.onActivity,
      onRaw: sessionOptions?.onRaw,
      onSession: sessionOptions?.onSession,
    });
    return text || "(Çıktı yok)";
  }

  const provider = getProviderRecord(db, providerId);
  if (!provider) {
    throw new Error(`Sağlayıcı bulunamadı: ${providerId}`);
  }

  const history: ChatTurn[] = [];
  if (systemPrompt) {
    history.push({ role: "system", content: systemPrompt });
  }
  if (sessionOptions?.conversationHistory && sessionOptions.conversationHistory.length > 0) {
    for (const turn of sessionOptions.conversationHistory.slice(-16)) {
      if (turn.content.trim()) {
        history.push({ role: turn.role, content: turn.content });
      }
    }
  }
  history.push({ role: "user", content: prompt });

  const toolDefs = getToolDefinitions(safeTools);
  let output = "";

  for (let round = 0; round < 5; round++) {
    let roundText = "";
    const toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];

    for await (const chunk of streamCompletion(
      provider,
      model,
      history,
      signal,
      toolDefs.length > 0 ? toolDefs : undefined,
    )) {
      if (chunk.type === "delta") {
        roundText += chunk.text;
        output += chunk.text;
        await onDelta(chunk.text);
      } else if (chunk.type === "tool_call") {
        toolCalls.push(chunk.call);
      }
    }

    if (toolCalls.length === 0) {
      break;
    }

    history.push({
      role: "assistant",
      content: roundText,
      tool_calls: toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: JSON.stringify(tc.args) },
      })),
    });

    const pendingToolImages: ChatImage[] = [];
    for (const tc of toolCalls) {
      await sessionOptions?.onActivity?.(`tool:${tc.name}`);
      const allowed = safeTools.includes(tc.name as ToolName);
      let res: { ok: boolean; output: string; images?: ChatImage[] };
      const extraHookContexts: string[] = [];
      if (!allowed) {
        res = { ok: false, output: `Akış adımında "${tc.name}" aracı otomatik çalıştırılamaz.` };
      } else if (tc.name === "ask_user" && sessionOptions?.onQuestion) {
        const outcome = await askUser({
          db,
          chatId: sessionOptions.questionContext?.chatId ?? null,
          agentId: step.agentId ?? null,
          agentName: sessionOptions.questionContext?.agentName ?? step.name,
          args: tc.args,
          signal,
          onQuestion: (view) => {
            void sessionOptions.onQuestion?.(view);
          },
        });
        res = { ok: outcome.ok, output: outcome.output };
      } else {
        const hookCtx = { workspaceDir, agentId: step.agentId ?? null, signal };
        const preHook = await runPreToolHooks(tc.name as ToolName, tc.args, hookCtx);
        extraHookContexts.push(...preHook.additionalContexts);
        if (preHook.permission === "deny" || preHook.permission === "ask") {
          res = {
            ok: false,
            output:
              preHook.agentMessage ??
              preHook.userMessage ??
              `Hook "${tc.name}" aracını engelledi.`,
          };
        } else {
          res = await executeTool(tc.name as ToolName, preHook.args, workspaceDir, db);
          const postHook = await runPostToolHooks(tc.name as ToolName, preHook.args, res, hookCtx);
          extraHookContexts.push(...postHook.additionalContexts);
        }
      }
      await sessionOptions?.onActivity?.(`tool_done:${tc.name}`);
      history.push({
        role: "tool",
        tool_call_id: tc.id,
        name: tc.name,
        content: res.output,
      });
      if (res.images && res.images.length > 0) {
        pendingToolImages.push(...res.images);
      }
      if (extraHookContexts.length > 0) {
        history.push({
          role: "system",
          content: `[Hook bağlamı]\n${extraHookContexts.join("\n\n")}`,
        });
      }
    }
    // Görseller araç yanıtları bittikten sonra kullanıcı turu olarak eklenir (sağlayıcı sırası korunur).
    if (pendingToolImages.length > 0) {
      history.push({
        role: "user",
        content: "[Araç tarafından okunan görsel(ler)]",
        images: pendingToolImages,
      });
    }
  }

  return output.trim() || "(Çıktı yok)";
}

export function seedDefaultWorkflows(db: AppDatabase): void {
  seedContentCreationWorkflows(db);
  const seeded = db
    .prepare("SELECT value FROM settings WHERE key = 'default_workflows_seeded'")
    .get() as { value: string } | undefined;
  if (seeded?.value === "1") {
    return;
  }

  const defaults: Array<{
    id: string;
    name: string;
    description: string;
    mode: WorkflowMode;
    steps: WorkflowStep[];
  }> = [
    {
      id: "builtin-seq-code",
      name: "Planla → Yaz → Kontrol et → Özetle",
      description: "Sıralı kod görevi akışı. Her adımın ajan, model veya oturumlu aracını düzenleyebilirsiniz.",
      mode: "sequential",
      steps: [
        {
          id: "step-plan",
          name: "Planla",
          instruction: "Görevi kısa, net uygulama adımlarına böl.",
          targetType: "agent",
          agentId: "builtin-arastirmaci",
          providerId: null,
          model: null,
          cliToolId: null,
          systemPrompt: "",
        },
        {
          id: "step-write",
          name: "Yaz",
          instruction: "Planı temel alarak çözümü ve kod taslağını üret.",
          targetType: "agent",
          agentId: "builtin-kodcu",
          providerId: null,
          model: null,
          cliToolId: null,
          systemPrompt: "",
        },
        {
          id: "step-review",
          name: "Kontrol et",
          instruction: "Önceki adımdaki çözümü hatalar, eksikler ve kenar durumlar açısından denetle.",
          targetType: "agent",
          agentId: "builtin-arastirmaci",
          providerId: null,
          model: null,
          cliToolId: null,
          systemPrompt: "",
        },
        {
          id: "step-summary",
          name: "Özetle",
          instruction: "Kullanıcı için nihai, derli toplu özeti yaz.",
          targetType: "agent",
          agentId: "builtin-asistan",
          providerId: null,
          model: null,
          cliToolId: null,
          systemPrompt: "",
        },
      ],
    },
    {
      id: "builtin-team-default",
      name: "Uzman takımı (Yönetici + Kodcu + Araştırmacı)",
      description: "Yönetici görevi uzmanlara böler, sonuçları tek yanıtta birleştirir.",
      mode: "team",
      steps: [
        {
          id: "team-manager",
          name: "Yönetici",
          instruction: "Görevi uzmanlara paylaştır ve gelen çıktıları birleştir.",
          targetType: "agent",
          agentId: "builtin-asistan",
          providerId: null,
          model: null,
          cliToolId: null,
          systemPrompt: "",
        },
        {
          id: "team-coder",
          name: "Kodcu",
          instruction: "Teknik uygulama, mimari ve kod çözümünü hazırla.",
          targetType: "agent",
          agentId: "builtin-kodcu",
          providerId: null,
          model: null,
          cliToolId: null,
          systemPrompt: "",
        },
        {
          id: "team-researcher",
          name: "Araştırmacı",
          instruction: "Riskleri, alternatifleri ve proje bağlamını analiz et.",
          targetType: "agent",
          agentId: "builtin-arastirmaci",
          providerId: null,
          model: null,
          cliToolId: null,
          systemPrompt: "",
        },
      ],
    },
  ];

  const insert = db.prepare(
    `INSERT OR IGNORE INTO workflows (id, name, description, mode, steps_json)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const wf of defaults) {
    insert.run(wf.id, wf.name, wf.description, wf.mode, JSON.stringify(wf.steps));
  }
  db.prepare(
    `INSERT INTO settings (key, value) VALUES ('default_workflows_seeded', '1')
     ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now')`,
  ).run();
}

export function seedContentCreationWorkflows(db: AppDatabase): void {
  const seeded = db
    .prepare("SELECT value FROM settings WHERE key = 'content_workflows_seeded'")
    .get() as { value: string } | undefined;
  if (seeded?.value === "1") {
    return;
  }

  const makeContentSteps = (
    prefix: string,
    draftInstruction: string,
    reviewInstruction: string,
    finalInstruction: string,
  ): WorkflowStep[] => [
    {
      id: `${prefix}-rag`,
      name: "RAG Bağlamı Getir",
      instruction:
        "Çalışma klasöründeki ilgili dosyaları, mevcut belgeleri ve git değişikliklerini tarayıp kanıtlı bağlam özeti çıkar.",
      targetType: "agent",
      agentId: "builtin-arastirmaci",
      providerId: null,
      model: null,
      cliToolId: null,
      systemPrompt: "",
      condition: "always",
      maxLoops: 1,
      mapOver: "none",
    },
    {
      id: `${prefix}-draft`,
      name: "Taslak Yaz",
      instruction: draftInstruction,
      targetType: "agent",
      agentId: "builtin-kodcu",
      providerId: null,
      model: null,
      cliToolId: null,
      systemPrompt: "",
      condition: "on_success",
      maxLoops: 1,
      mapOver: "none",
    },
    {
      id: `${prefix}-review`,
      name: "Denetçi Kontrolü",
      instruction: `${reviewInstruction} Ciddi eksik varsa çıktıda [REVIZE] etiketiyle düzeltme listesi ver.`,
      targetType: "agent",
      agentId: "builtin-arastirmaci",
      providerId: null,
      model: null,
      cliToolId: null,
      systemPrompt: "",
      condition: "on_success",
      maxLoops: 1,
      mapOver: "none",
    },
    {
      id: `${prefix}-revise`,
      name: "Revizyon ve Kaynaklı Çıktı",
      instruction: finalInstruction,
      targetType: "agent",
      agentId: "builtin-asistan",
      providerId: null,
      model: null,
      cliToolId: null,
      systemPrompt: "",
      condition: "on_success",
      maxLoops: 3,
      mapOver: "none",
    },
  ];

  const contentTemplates: Array<{
    id: string;
    name: string;
    description: string;
    mode: WorkflowMode;
    steps: WorkflowStep[];
  }> = [
    {
      id: "builtin-content-readme",
      name: "İçerik: README Güncelle",
      description: "Proje bağlamını tarar, README taslağı yazar, denetler ve kaynaklı nihai belge üretir.",
      mode: "sequential",
      steps: makeContentSteps(
        "readme",
        "Toplanan bağlama göre kurulum, mimari, kullanım ve ortam değişkenleri bölümlerini içeren güncel README taslağı yaz.",
        "README taslağındaki komutları, dosya yollarını ve eksikleri doğrula.",
        "Denetçi notlarını uygulayarak yayına hazır, kaynaklı README Markdown çıktısını oluştur.",
      ),
    },
    {
      id: "builtin-content-pr",
      name: "İçerik: PR Açıklaması",
      description: "Değişiklik özetini, riskleri ve test planını içeren yapılandırılmış PR açıklaması üretir.",
      mode: "sequential",
      steps: makeContentSteps(
        "pr",
        "Amaç, yapılan değişiklikler, etkilenen dosyalar ve doğrulama adımlarıyla net bir PR açıklaması taslağı yaz.",
        "PR açıklamasının değişikliklerle tutarlılığını ve test kanıtlarının eksiksizliğini kontrol et.",
        "Denetçi geri bildirimini işleyerek kopyalamaya hazır nihai PR açıklamasını üret.",
      ),
    },
    {
      id: "builtin-content-changelog",
      name: "İçerik: Changelog",
      description: "Keep a Changelog biçiminde sürüm notları (Added, Changed, Fixed) üretir.",
      mode: "sequential",
      steps: makeContentSteps(
        "changelog",
        "Değişiklikleri Added / Changed / Fixed başlıkları altında kısa ve kullanıcı odaklı maddelerle taslakla.",
        "Sürüm notlarında belirsiz veya kodla çelişen maddeleri denetle.",
        "Denetim sonrası temiz, sürümlü Changelog Markdown çıktısını hazırla.",
      ),
    },
    {
      id: "builtin-content-tech-brief",
      name: "İçerik: Teknik Özet",
      description: "Mimari kararlar, riskler ve sonraki adımlar için karar almaya hazır teknik özet üretir.",
      mode: "sequential",
      steps: makeContentSteps(
        "tech-brief",
        "Problem, mevcut durum, önerilen mimari, riskler ve önerilen adımlar başlıklarıyla teknik özet taslağı yaz.",
        "Teknik özetteki varsayımları ve dosya/sembol referanslarını doğrula.",
        "Kaynaklı ve yönetici/mühendis okumasına hazır nihai teknik özeti üret.",
      ),
    },
    {
      id: "builtin-content-commit",
      name: "İçerik: Commit Metni",
      description: "Conventional Commits biçiminde başlık ve gövde içeren commit mesajı üretir.",
      mode: "sequential",
      steps: makeContentSteps(
        "commit",
        "Conventional Commits (<type>(<scope>): <description>) standardında kısa başlık ve maddeli gövde taslağı yaz.",
        "Commit türünün, kapsamının ve emir kipinin proje kurallarına uygunluğunu denetle.",
        "Doğrudan git commit ile kullanılabilecek nihai commit metnini üret.",
      ),
    },
  ];

  const insert = db.prepare(
    `INSERT OR IGNORE INTO workflows (id, name, description, mode, steps_json)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const wf of contentTemplates) {
    insert.run(wf.id, wf.name, wf.description, wf.mode, JSON.stringify(wf.steps));
  }
  db.prepare(
    `INSERT INTO settings (key, value) VALUES ('content_workflows_seeded', '1')
     ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now')`,
  ).run();
}
