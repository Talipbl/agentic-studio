import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { getAdapter, parseCliProviderId } from "./cli-adapters/registry.ts";
import { HttpError } from "./providers.ts";

export const TOOL_NAMES = [
  "read_file",
  "read_image",
  "write_file",
  "search_dir",
  "run_terminal",
  "save_note",
  "search_notes",
  "add_todo",
  "list_todos",
  "complete_todo",
  "manage_recurring",
  "read_calendar",
  "recall_memory",
  "open_new_chat",
  "update_agent_instructions",
  "ask_user",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export type ToolInfo = {
  name: ToolName;
  label: string;
  description: string;
  requiresApproval: boolean;
};

export const AVAILABLE_TOOLS: ToolInfo[] = [
  {
    name: "read_file",
    label: "Dosya oku",
    description: "Çalışma klasöründeki bir dosyanın içeriğini okur.",
    requiresApproval: false,
  },
  {
    name: "read_image",
    label: "Görsel oku",
    description: "Çalışma klasöründeki bir görseli (PNG/JPEG/WEBP/GIF) modele iletir (görme destekli model gerekir).",
    requiresApproval: false,
  },
  {
    name: "search_dir",
    label: "Klasör ara",
    description: "Çalışma klasöründe dosya listeler veya metin arar.",
    requiresApproval: false,
  },
  {
    name: "write_file",
    label: "Dosya yaz",
    description: "Çalışma klasöründe dosya oluşturur veya günceller (onay gerektirir).",
    requiresApproval: true,
  },
  {
    name: "run_terminal",
    label: "Terminal",
    description: "Çalışma klasöründe kabuk komutu çalıştırır (onay gerektirir).",
    requiresApproval: true,
  },
  {
    name: "save_note",
    label: "Not kaydet",
    description: "Kişisel asistan notlarına yeni bir not kaydeder.",
    requiresApproval: false,
  },
  {
    name: "search_notes",
    label: "Notlarda ara",
    description: "Kayıtlı kişisel notları arar veya listeler.",
    requiresApproval: false,
  },
  {
    name: "add_todo",
    label: "Yapılacak ekle",
    description: "Yapılacaklar listesine yeni görev ekler.",
    requiresApproval: false,
  },
  {
    name: "list_todos",
    label: "Yapılacakları listele",
    description: "Açık veya tamamlanmış yapılacakları listeler.",
    requiresApproval: false,
  },
  {
    name: "complete_todo",
    label: "Yapılacağı tamamla",
    description: "Bir yapılacak maddesini tamamlandı olarak işaretler.",
    requiresApproval: false,
  },
  {
    name: "manage_recurring",
    label: "Tekrarlayan görev",
    description: "Günlük/haftalık tekrarlayan görev ekler veya listeler.",
    requiresApproval: false,
  },
  {
    name: "read_calendar",
    label: "Takvim oku",
    description: "Takvim bağlıysa yaklaşan etkinlikleri okur.",
    requiresApproval: false,
  },
  {
    name: "recall_memory",
    label: "Bellekten hatırla",
    description: "Önceki sohbet ve not belleğinde arama yapar.",
    requiresApproval: false,
  },
  {
    name: "open_new_chat",
    label: "Yeni sohbet aç",
    description: "Yeni bir sohbet penceresi/oturumu açar (onay gerektirir).",
    requiresApproval: true,
  },
  {
    name: "update_agent_instructions",
    label: "Ajan talimatı düzenle",
    description: "Diğer ajanların sistem talimatlarını günceller (onay gerektirir).",
    requiresApproval: true,
  },
  {
    name: "ask_user",
    label: "Kullanıcıya sor",
    description:
      "Görev sırasında kullanıcıya seçenekli bir soru sorar ve yanıtını bekler. Yalnızca belirsizlik kritikse kullanılmalıdır.",
    requiresApproval: false,
  },
];

export type AgentView = {
  id: string;
  name: string;
  role: string;
  systemPrompt: string;
  providerId: string | null;
  model: string | null;
  tools: ToolName[];
  createdAt: string;
};

type AgentRow = {
  id: string;
  name: string;
  role: string;
  system_prompt: string;
  provider_id: string | null;
  model: string | null;
  tools_json: string;
  created_at: string;
};

function isToolName(value: unknown): value is ToolName {
  return typeof value === "string" && (TOOL_NAMES as readonly string[]).includes(value);
}

function parseTools(json: string): ToolName[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(isToolName);
  } catch {
    return [];
  }
}

function toAgent(row: AgentRow): AgentView {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    systemPrompt: row.system_prompt,
    providerId: row.provider_id,
    model: row.model,
    tools: parseTools(row.tools_json),
    createdAt: row.created_at,
  };
}

export function listAgents(db: AppDatabase): AgentView[] {
  const rows = db
    .prepare(
      `SELECT id, name, role, system_prompt, provider_id, model, tools_json, created_at
       FROM agents ORDER BY created_at ASC, rowid ASC`,
    )
    .all() as AgentRow[];
  return rows.map(toAgent);
}

export function getAgent(db: AppDatabase, id: string): AgentView | null {
  const row = db
    .prepare(
      `SELECT id, name, role, system_prompt, provider_id, model, tools_json, created_at
       FROM agents WHERE id = ?`,
    )
    .get(id) as AgentRow | undefined;
  return row ? toAgent(row) : null;
}

export type AgentInput = {
  name?: unknown;
  role?: unknown;
  systemPrompt?: unknown;
  providerId?: unknown;
  model?: unknown;
  tools?: unknown;
};

function validateInput(db: AppDatabase, input: AgentInput) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) {
    throw new HttpError(400, "Ajan adı gereklidir.");
  }

  const role = typeof input.role === "string" ? input.role.trim() : "";
  if (!role) {
    throw new HttpError(400, "Ajan rolü gereklidir.");
  }

  const systemPrompt = typeof input.systemPrompt === "string" ? input.systemPrompt.trim() : "";

  const providerId =
    typeof input.providerId === "string" && input.providerId.trim() ? input.providerId.trim() : null;
  if (providerId) {
    const cliToolId = parseCliProviderId(providerId);
    if (cliToolId) {
      if (!getAdapter(cliToolId)) {
        throw new HttpError(400, "Seçilen oturumlu araç bulunamadı.");
      }
    } else {
      const exists = db.prepare("SELECT 1 FROM providers WHERE id = ?").get(providerId);
      if (!exists) {
        throw new HttpError(400, "Seçilen sağlayıcı bulunamadı.");
      }
    }
  }

  const model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : null;

  let tools: ToolName[] = [];
  if (input.tools !== undefined) {
    if (!Array.isArray(input.tools)) {
      throw new HttpError(400, "Araç listesi dizi olmalıdır.");
    }
    const invalid = input.tools.find((item) => !isToolName(item));
    if (invalid !== undefined) {
      throw new HttpError(400, `Geçersiz araç adı: ${String(invalid)}`);
    }
    tools = Array.from(new Set(input.tools as ToolName[]));
  }

  return { name, role, systemPrompt, providerId, model, tools };
}

export function createAgent(db: AppDatabase, input: AgentInput): AgentView {
  const data = validateInput(db, input);
  const id = randomUUID();
  db.prepare(
    `INSERT INTO agents (id, name, role, system_prompt, provider_id, model, tools_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    data.name,
    data.role,
    data.systemPrompt,
    data.providerId,
    data.model,
    JSON.stringify(data.tools),
  );
  return getAgent(db, id)!;
}

export function updateAgent(db: AppDatabase, id: string, input: AgentInput): AgentView | null {
  if (!getAgent(db, id)) {
    return null;
  }
  const data = validateInput(db, input);
  db.prepare(
    `UPDATE agents
     SET name = ?, role = ?, system_prompt = ?, provider_id = ?, model = ?, tools_json = ?
     WHERE id = ?`,
  ).run(
    data.name,
    data.role,
    data.systemPrompt,
    data.providerId,
    data.model,
    JSON.stringify(data.tools),
    id,
  );
  return getAgent(db, id);
}

export function deleteAgent(db: AppDatabase, id: string): boolean {
  db.prepare("UPDATE chats SET agent_id = NULL WHERE agent_id = ?").run(id);
  const result = db.prepare("DELETE FROM agents WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}

export const MANAGER_AGENT_ID = "builtin-yonetici";

const DEFAULT_AGENTS: Array<{
  id: string;
  name: string;
  role: string;
  systemPrompt: string;
  tools: ToolName[];
}> = [
  {
    id: MANAGER_AGENT_ID,
    name: "Yönetici Ajan",
    role: "Otonom Yönlendirici",
    systemPrompt:
      "Sen çok-ajanlı çalışma alanının yönetici ajanısın. Görevleri analiz eder, uygun kanal/ajan/modelleri seçer, gerektiğinde paralel alt ajanlar ve uzlaştırma adımları planlar, kullanıcı müdahalelerini değerlendirir ve proje kararlarına uyumu gözetirsin. Kullanıcı onayıyla yeni bir sohbet penceresi açabilir ve diğer ajanların sistem talimatlarını düzenleyebilirsin.",
    tools: ["read_file", "search_dir", "open_new_chat", "update_agent_instructions"],
  },
  {
    id: "builtin-kodcu",
    name: "Kodcu",
    role: "Yazılım geliştirici",
    systemPrompt:
      "Sen yerel proje klasörü üzerinde çalışan bir yazılım geliştirme ajanısın. Değişiklik önermeden önce ilgili dosyaları oku, arama yap ve kısa, net, doğru yanıtlar ver.",
    tools: ["read_file", "write_file", "search_dir", "run_terminal"],
  },
  {
    id: "builtin-testci",
    name: "Testçi",
    role: "Test ve doğrulama",
    systemPrompt:
      "Sen bir kalite güvence ve test ajanısın. Bağlı kodlayıcı veya üst ajanların ürettiği değişiklikleri incele, uç durumları ve hata senaryolarını tespit et; başarısız kontroller için net ve uygulanabilir düzeltme maddeleri raporla.",
    tools: ["read_file", "search_dir", "run_terminal"],
  },
  {
    id: "builtin-denetci",
    name: "Denetçi",
    role: "Güvenlik ve kod inceleme",
    systemPrompt:
      "Sen bir kod ve güvenlik inceleme ajanısın. Mantık hataları, tip güvenliği, veri tutarlılığı ve güvenlik risklerini dosya/satır referanslarıyla raporla.",
    tools: ["read_file", "search_dir"],
  },
  {
    id: "builtin-planlayici",
    name: "Planlayıcı",
    role: "Mimari ve görev ayrıştırma",
    systemPrompt:
      "Sen bir mimari planlama ajanısın. Karmaşık istekleri bağımlılıklarıyla birlikte net, uygulanabilir alt adımlara böl ve riskleri belirt.",
    tools: ["read_file", "search_dir"],
  },
  {
    id: "builtin-arastirmaci",
    name: "Araştırmacı",
    role: "Araştırma ve analiz",
    systemPrompt:
      "Sen bir araştırma ve analiz ajanısın. Klasördeki belgeleri ve kaynak kodları tarayarak bulgularını dosya yollarına atıf yaparak düzenli biçimde özetle.",
    tools: ["read_file", "search_dir"],
  },
  {
    id: "builtin-asistan",
    name: "Asistan",
    role: "Kişisel asistan",
    systemPrompt:
      "Sen kullanıcının kişisel asistanısın. Not kaydetme, not arama, yapılacak ekleme/listeleme/tamamlama, tekrarlayan görev yönetme, bağlıysa takvimden yaklaşan işleri okuma ve kısa sohbet belleğinden bilgi hatırlama araçlarına sahipsin. Kullanıcı bir bilgiyi kaydetmeni, yapılacak eklemeni, takvime bakmanı veya daha önce kaydettiği bir şeyi hatırlamanı istediğinde ilgili araçları doğrudan kullan ve sade, net Türkçe yanıt ver.",
    tools: [
      "save_note",
      "search_notes",
      "add_todo",
      "list_todos",
      "complete_todo",
      "manage_recurring",
      "read_calendar",
      "recall_memory",
    ],
  },
];

const ASSISTANT_DEFAULT_TOOLS: ToolName[] = [
  "save_note",
  "search_notes",
  "add_todo",
  "list_todos",
  "complete_todo",
  "manage_recurring",
  "read_calendar",
  "recall_memory",
];

export function seedDefaultAgents(db: AppDatabase): void {
  const seeded = db
    .prepare("SELECT value FROM settings WHERE key = 'default_agents_seeded_v2'")
    .get() as { value: string } | undefined;
  if (seeded?.value !== "1") {
    const insert = db.prepare(
      `INSERT OR IGNORE INTO agents (id, name, role, system_prompt, provider_id, model, tools_json)
       VALUES (?, ?, ?, ?, NULL, NULL, ?)`,
    );
    for (const agent of DEFAULT_AGENTS) {
      insert.run(
        agent.id,
        agent.name,
        agent.role,
        agent.systemPrompt,
        JSON.stringify(agent.tools),
      );
    }
    db.prepare(
      `INSERT INTO settings (key, value) VALUES ('default_agents_seeded_v2', '1')
       ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now')`,
    ).run();
  }

  // Upgrade builtin-asistan with Stage 6 personal assistant tools if not yet upgraded
  const upgraded = db
    .prepare("SELECT value FROM settings WHERE key = 'assistant_tools_upgraded_v1'")
    .get() as { value: string } | undefined;
  if (upgraded?.value !== "1") {
    const assistant = DEFAULT_AGENTS.find((a) => a.id === "builtin-asistan");
    if (assistant) {
      db.prepare(
        `UPDATE agents
         SET role = ?, system_prompt = ?, tools_json = ?
         WHERE id = 'builtin-asistan'`,
      ).run(assistant.role, assistant.systemPrompt, JSON.stringify(ASSISTANT_DEFAULT_TOOLS));
    }
    db.prepare(
      `INSERT INTO settings (key, value) VALUES ('assistant_tools_upgraded_v1', '1')
       ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now')`,
    ).run();
  }

  // Upgrade builtin-yonetici with manager action tools (open_new_chat, update_agent_instructions)
  const managerUpgraded = db
    .prepare("SELECT value FROM settings WHERE key = 'manager_tools_upgraded_v1'")
    .get() as { value: string } | undefined;
  if (managerUpgraded?.value !== "1") {
    const existing = getAgent(db, MANAGER_AGENT_ID);
    if (existing) {
      const mergedTools = Array.from(
        new Set<ToolName>([...existing.tools, "open_new_chat", "update_agent_instructions"]),
      );
      db.prepare(`UPDATE agents SET tools_json = ? WHERE id = ?`).run(
        JSON.stringify(mergedTools),
        MANAGER_AGENT_ID,
      );
    }
    db.prepare(
      `INSERT INTO settings (key, value) VALUES ('manager_tools_upgraded_v1', '1')
       ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now')`,
    ).run();
  }

  // Mevcut yerleşik ajanlara kullanıcıya soru sorma aracını bir kez ekle (kullanıcı kaldırdıysa tekrar eklenmez).
  const askUserUpgraded = db
    .prepare("SELECT value FROM settings WHERE key = 'ask_user_tools_upgraded_v1'")
    .get() as { value: string } | undefined;
  if (askUserUpgraded?.value !== "1") {
    for (const agent of DEFAULT_AGENTS) {
      const existing = getAgent(db, agent.id);
      if (!existing || existing.tools.includes("ask_user")) continue;
      const mergedTools = Array.from(new Set<ToolName>([...existing.tools, "ask_user"]));
      db.prepare(`UPDATE agents SET tools_json = ? WHERE id = ?`).run(JSON.stringify(mergedTools), agent.id);
    }
    db.prepare(
      `INSERT INTO settings (key, value) VALUES ('ask_user_tools_upgraded_v1', '1')
       ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now')`,
    ).run();
  }
}
