import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { HttpError } from "./providers.ts";

export const TASK_DOMAINS = [
  "coding",
  "debugging",
  "architecture",
  "research",
  "writing",
  "general",
] as const;

export type TaskDomain = (typeof TASK_DOMAINS)[number];

export const DOMAIN_LABELS: Record<TaskDomain, string> = {
  coding: "Kodlama",
  debugging: "Hata ayıklama",
  architecture: "Mimari ve tasarım",
  research: "Araştırma ve analiz",
  writing: "Yazı ve özetleme",
  general: "Genel",
};

export type CapabilityTargetType = "agent" | "model" | "cli";

export type CapabilityProfile = {
  id: string;
  targetType: CapabilityTargetType;
  targetId: string;
  model: string;
  label: string;
  domain: TaskDomain;
  score: number;
  successCount: number;
  failureCount: number;
  avgLatencyMs: number;
  userThumbsUp: number;
  userThumbsDown: number;
  overrideCount: number;
  managerNotes: string;
  updatedAt: string;
};

export type TaskEvaluation = {
  id: string;
  sessionId: string | null;
  domain: TaskDomain;
  taskSummary: string;
  targetType: CapabilityTargetType;
  targetId: string;
  model: string;
  targetLabel: string;
  success: boolean;
  latencyMs: number;
  userRating: number | null;
  wasOverridden: boolean;
  managerNote: string;
  createdAt: string;
};

export type OrchestratorPreset = {
  id: string;
  name: string;
  description: string;
  preferredChannel: "auto" | CapabilityTargetType;
  preferredCliToolId: string | null;
  preferredAgentId: string | null;
  preferredProviderId: string | null;
  preferredModel: string | null;
  allowedChannels: CapabilityTargetType[];
  createdAt: string;
};

type ProfileRow = {
  id: string;
  target_type: CapabilityTargetType;
  target_id: string;
  model: string;
  label: string;
  domain: TaskDomain;
  score: number;
  success_count: number;
  failure_count: number;
  avg_latency_ms: number;
  user_thumbs_up: number;
  user_thumbs_down: number;
  override_count: number;
  manager_notes: string;
  updated_at: string;
};

type EvalRow = {
  id: string;
  session_id: string | null;
  domain: TaskDomain;
  task_summary: string;
  target_type: CapabilityTargetType;
  target_id: string;
  model: string;
  target_label: string;
  success: number;
  latency_ms: number;
  user_rating: number | null;
  was_overridden: number;
  manager_note: string;
  created_at: string;
};

type PresetRow = {
  id: string;
  name: string;
  description: string;
  preferred_channel: "auto" | CapabilityTargetType;
  preferred_cli_tool_id: string | null;
  preferred_agent_id: string | null;
  preferred_provider_id: string | null;
  preferred_model: string | null;
  allowed_channels_json: string;
  created_at: string;
};

export function isTaskDomain(value: unknown): value is TaskDomain {
  return typeof value === "string" && (TASK_DOMAINS as readonly string[]).includes(value);
}

export function classifyTaskDomain(task: string): TaskDomain {
  const text = task.toLowerCase();
  if (/(hata|bug|fix|düzelt|crash|exception|stack|neden çalışm|debug|sorun)/.test(text)) {
    return "debugging";
  }
  if (/(mimari|tasarım|architecture|yapı|karşılaştır|plan|yol haritası|şema|ölçek)/.test(text)) {
    return "architecture";
  }
  if (/(araştır|incele|analiz|bul|tara|doküman|rapor|kaynak|nasıl çalış)/.test(text)) {
    return "research";
  }
  if (/(kod|fonksiyon|component|bileşen|endpoint|api|refactor|test yaz|uygula|script|ts|typescript|react)/.test(text)) {
    return "coding";
  }
  if (/(özetle|yaz|metin|mail|e-posta|çevir|readme|belge)/.test(text)) {
    return "writing";
  }
  return "general";
}

function toProfile(row: ProfileRow): CapabilityProfile {
  return {
    id: row.id,
    targetType: row.target_type,
    targetId: row.target_id,
    model: row.model,
    label: row.label,
    domain: row.domain,
    score: Number(row.score.toFixed(3)),
    successCount: row.success_count,
    failureCount: row.failure_count,
    avgLatencyMs: row.avg_latency_ms,
    userThumbsUp: row.user_thumbs_up,
    userThumbsDown: row.user_thumbs_down,
    overrideCount: row.override_count,
    managerNotes: row.manager_notes,
    updatedAt: row.updated_at,
  };
}

function toEvaluation(row: EvalRow): TaskEvaluation {
  return {
    id: row.id,
    sessionId: row.session_id,
    domain: row.domain,
    taskSummary: row.task_summary,
    targetType: row.target_type,
    targetId: row.target_id,
    model: row.model,
    targetLabel: row.target_label,
    success: Boolean(row.success),
    latencyMs: row.latency_ms,
    userRating: row.user_rating,
    wasOverridden: Boolean(row.was_overridden),
    managerNote: row.manager_note,
    createdAt: row.created_at,
  };
}

function toPreset(row: PresetRow): OrchestratorPreset {
  let allowed: CapabilityTargetType[] = ["cli", "agent", "model"];
  try {
    const parsed = JSON.parse(row.allowed_channels_json) as unknown;
    if (Array.isArray(parsed)) {
      allowed = parsed.filter(
        (item): item is CapabilityTargetType =>
          item === "cli" || item === "agent" || item === "model",
      );
    }
  } catch {
    // varsayılan
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    preferredChannel: row.preferred_channel,
    preferredCliToolId: row.preferred_cli_tool_id,
    preferredAgentId: row.preferred_agent_id,
    preferredProviderId: row.preferred_provider_id,
    preferredModel: row.preferred_model,
    allowedChannels: allowed.length > 0 ? allowed : ["cli", "agent", "model"],
    createdAt: row.created_at,
  };
}

function computeCompositeScore(stats: {
  successCount: number;
  failureCount: number;
  avgLatencyMs: number;
  userThumbsUp: number;
  userThumbsDown: number;
  overrideCount: number;
}): number {
  // Laplace / Bayesian yumuşatma: az örnekte aşırı uçlara zıplamasın
  const reliability = (stats.successCount + 1.5) / (stats.successCount + stats.failureCount + 2.5);
  const feedbackTotal = stats.userThumbsUp + stats.userThumbsDown;
  const feedbackScore =
    feedbackTotal > 0 ? (stats.userThumbsUp + 0.5) / (feedbackTotal + 1) : 0.65;
  const speedBonus = stats.avgLatencyMs > 0 ? Math.max(0.3, 1 - stats.avgLatencyMs / 90_000) : 0.7;
  const overridePenalty = Math.min(0.18, stats.overrideCount * 0.03);

  const raw = reliability * 0.55 + feedbackScore * 0.35 + speedBonus * 0.1 - overridePenalty;
  return Math.max(0.05, Math.min(0.99, Number(raw.toFixed(3))));
}

export function listCapabilityProfiles(db: AppDatabase, domain?: TaskDomain): CapabilityProfile[] {
  const rows = (
    domain
      ? db
          .prepare(
            `SELECT * FROM capability_profiles WHERE domain = ? ORDER BY score DESC, updated_at DESC`,
          )
          .all(domain)
      : db
          .prepare(`SELECT * FROM capability_profiles ORDER BY domain ASC, score DESC, updated_at DESC`)
          .all()
  ) as ProfileRow[];
  return rows.map(toProfile);
}

export function upsertCapabilityProfile(
  db: AppDatabase,
  input: {
    targetType: CapabilityTargetType;
    targetId: string;
    model?: string | null;
    label: string;
    domain: TaskDomain;
    score?: number;
    managerNotes?: string;
  },
): CapabilityProfile {
  const model = (input.model ?? "").trim();
  const existing = db
    .prepare(
      `SELECT * FROM capability_profiles
       WHERE target_type = ? AND target_id = ? AND model = ? AND domain = ?`,
    )
    .get(input.targetType, input.targetId, model, input.domain) as ProfileRow | undefined;

  if (existing) {
    const nextScore =
      typeof input.score === "number"
        ? Math.max(0.05, Math.min(0.99, Number(input.score.toFixed(3))))
        : existing.score;
    const nextNotes =
      typeof input.managerNotes === "string" ? input.managerNotes.trim() : existing.manager_notes;
    db.prepare(
      `UPDATE capability_profiles
       SET label = ?, score = ?, manager_notes = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(input.label || existing.label, nextScore, nextNotes, existing.id);
    return toProfile(
      db.prepare("SELECT * FROM capability_profiles WHERE id = ?").get(existing.id) as ProfileRow,
    );
  }

  const id = randomUUID();
  const initialScore =
    typeof input.score === "number" ? Math.max(0.05, Math.min(0.99, input.score)) : 0.65;
  db.prepare(
    `INSERT INTO capability_profiles
       (id, target_type, target_id, model, label, domain, score, manager_notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.targetType,
    input.targetId,
    model,
    input.label,
    input.domain,
    initialScore,
    (input.managerNotes ?? "").trim(),
  );
  return toProfile(db.prepare("SELECT * FROM capability_profiles WHERE id = ?").get(id) as ProfileRow);
}

export function recordTaskEvaluation(
  db: AppDatabase,
  input: {
    sessionId?: string | null;
    domain: TaskDomain;
    taskSummary: string;
    targetType: CapabilityTargetType;
    targetId: string;
    model?: string | null;
    targetLabel: string;
    success: boolean;
    latencyMs: number;
    wasOverridden?: boolean;
    managerNote?: string;
  },
): { evaluation: TaskEvaluation; profile: CapabilityProfile } {
  const evalId = randomUUID();
  const model = (input.model ?? "").trim();
  const note = (input.managerNote ?? "").trim();

  db.prepare(
    `INSERT INTO task_evaluations
       (id, session_id, domain, task_summary, target_type, target_id, model, target_label, success, latency_ms, was_overridden, manager_note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    evalId,
    input.sessionId ?? null,
    input.domain,
    input.taskSummary.slice(0, 240),
    input.targetType,
    input.targetId,
    model,
    input.targetLabel,
    input.success ? 1 : 0,
    Math.max(0, Math.round(input.latencyMs)),
    input.wasOverridden ? 1 : 0,
    note,
  );

  const existing = db
    .prepare(
      `SELECT * FROM capability_profiles
       WHERE target_type = ? AND target_id = ? AND model = ? AND domain = ?`,
    )
    .get(input.targetType, input.targetId, model, input.domain) as ProfileRow | undefined;

  let profileId: string;
  if (existing) {
    profileId = existing.id;
    const successCount = existing.success_count + (input.success ? 1 : 0);
    const failureCount = existing.failure_count + (input.success ? 0 : 1);
    const total = successCount + failureCount;
    const avgLatencyMs = Math.round(
      (existing.avg_latency_ms * (total - 1) + Math.max(0, input.latencyMs)) / total,
    );
    const overrideCount = existing.override_count + (input.wasOverridden ? 1 : 0);
    const score = computeCompositeScore({
      successCount,
      failureCount,
      avgLatencyMs,
      userThumbsUp: existing.user_thumbs_up,
      userThumbsDown: existing.user_thumbs_down,
      overrideCount,
    });
    const nextNotes = note || existing.manager_notes;

    db.prepare(
      `UPDATE capability_profiles
       SET label = ?, score = ?, success_count = ?, failure_count = ?, avg_latency_ms = ?,
           override_count = ?, manager_notes = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(
      input.targetLabel,
      score,
      successCount,
      failureCount,
      avgLatencyMs,
      overrideCount,
      nextNotes,
      existing.id,
    );
  } else {
    profileId = randomUUID();
    const successCount = input.success ? 1 : 0;
    const failureCount = input.success ? 0 : 1;
    const overrideCount = input.wasOverridden ? 1 : 0;
    const score = computeCompositeScore({
      successCount,
      failureCount,
      avgLatencyMs: input.latencyMs,
      userThumbsUp: 0,
      userThumbsDown: 0,
      overrideCount,
    });
    db.prepare(
      `INSERT INTO capability_profiles
         (id, target_type, target_id, model, label, domain, score, success_count, failure_count, avg_latency_ms, override_count, manager_notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      profileId,
      input.targetType,
      input.targetId,
      model,
      input.targetLabel,
      input.domain,
      score,
      successCount,
      failureCount,
      Math.max(0, Math.round(input.latencyMs)),
      overrideCount,
      note,
    );
  }

  return {
    evaluation: toEvaluation(
      db.prepare("SELECT * FROM task_evaluations WHERE id = ?").get(evalId) as EvalRow,
    ),
    profile: toProfile(
      db.prepare("SELECT * FROM capability_profiles WHERE id = ?").get(profileId) as ProfileRow,
    ),
  };
}

export function listEvaluations(db: AppDatabase, limit = 40): TaskEvaluation[] {
  const rows = db
    .prepare("SELECT * FROM task_evaluations ORDER BY created_at DESC, rowid DESC LIMIT ?")
    .all(limit) as EvalRow[];
  return rows.map(toEvaluation);
}

export function rateEvaluation(
  db: AppDatabase,
  evalId: string,
  rating: 1 | -1,
): { evaluation: TaskEvaluation; profile: CapabilityProfile | null } | null {
  const row = db
    .prepare("SELECT * FROM task_evaluations WHERE id = ?")
    .get(evalId) as EvalRow | undefined;
  if (!row) {
    return null;
  }

  const prev = row.user_rating;
  db.prepare("UPDATE task_evaluations SET user_rating = ? WHERE id = ?").run(rating, evalId);

  const profileRow = db
    .prepare(
      `SELECT * FROM capability_profiles
       WHERE target_type = ? AND target_id = ? AND model = ? AND domain = ?`,
    )
    .get(row.target_type, row.target_id, row.model, row.domain) as ProfileRow | undefined;

  let updatedProfile: CapabilityProfile | null = null;
  if (profileRow) {
    let up = profileRow.user_thumbs_up;
    let down = profileRow.user_thumbs_down;
    if (prev === 1) up = Math.max(0, up - 1);
    if (prev === -1) down = Math.max(0, down - 1);
    if (rating === 1) up += 1;
    if (rating === -1) down += 1;

    const score = computeCompositeScore({
      successCount: profileRow.success_count,
      failureCount: profileRow.failure_count,
      avgLatencyMs: profileRow.avg_latency_ms,
      userThumbsUp: up,
      userThumbsDown: down,
      overrideCount: profileRow.override_count,
    });
    db.prepare(
      `UPDATE capability_profiles
       SET user_thumbs_up = ?, user_thumbs_down = ?, score = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(up, down, score, profileRow.id);
    updatedProfile = toProfile(
      db.prepare("SELECT * FROM capability_profiles WHERE id = ?").get(profileRow.id) as ProfileRow,
    );
  }

  return {
    evaluation: toEvaluation(
      db.prepare("SELECT * FROM task_evaluations WHERE id = ?").get(evalId) as EvalRow,
    ),
    profile: updatedProfile,
  };
}

export function listPresets(db: AppDatabase): OrchestratorPreset[] {
  const rows = db
    .prepare("SELECT * FROM orchestrator_presets ORDER BY created_at ASC, rowid ASC")
    .all() as PresetRow[];
  return rows.map(toPreset);
}

export function getPreset(db: AppDatabase, id: string): OrchestratorPreset | null {
  const row = db
    .prepare("SELECT * FROM orchestrator_presets WHERE id = ?")
    .get(id) as PresetRow | undefined;
  return row ? toPreset(row) : null;
}

export function createPreset(
  db: AppDatabase,
  input: Record<string, unknown>,
): OrchestratorPreset {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) {
    throw new HttpError(400, "Preset adı gereklidir.");
  }
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const preferredChannel =
    input.preferredChannel === "cli" ||
    input.preferredChannel === "agent" ||
    input.preferredChannel === "model"
      ? input.preferredChannel
      : "auto";
  const allowedChannels = Array.isArray(input.allowedChannels)
    ? input.allowedChannels.filter(
        (c): c is CapabilityTargetType => c === "cli" || c === "agent" || c === "model",
      )
    : ["cli", "agent", "model"];

  const id = randomUUID();
  db.prepare(
    `INSERT INTO orchestrator_presets
       (id, name, description, preferred_channel, preferred_cli_tool_id, preferred_agent_id, preferred_provider_id, preferred_model, allowed_channels_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    name,
    description,
    preferredChannel,
    typeof input.preferredCliToolId === "string" && input.preferredCliToolId.trim()
      ? input.preferredCliToolId.trim()
      : null,
    typeof input.preferredAgentId === "string" && input.preferredAgentId.trim()
      ? input.preferredAgentId.trim()
      : null,
    typeof input.preferredProviderId === "string" && input.preferredProviderId.trim()
      ? input.preferredProviderId.trim()
      : null,
    typeof input.preferredModel === "string" && input.preferredModel.trim()
      ? input.preferredModel.trim()
      : null,
    JSON.stringify(allowedChannels.length > 0 ? allowedChannels : ["cli", "agent", "model"]),
  );
  return getPreset(db, id)!;
}

export function deletePreset(db: AppDatabase, id: string): boolean {
  const res = db.prepare("DELETE FROM orchestrator_presets WHERE id = ?").run(id);
  return Number(res.changes) > 0;
}

export function seedDefaultPresets(db: AppDatabase): void {
  const seeded = db
    .prepare("SELECT value FROM settings WHERE key = 'default_presets_seeded'")
    .get() as { value: string } | undefined;
  if (seeded?.value === "1") {
    return;
  }

  const insert = db.prepare(
    `INSERT OR IGNORE INTO orchestrator_presets
       (id, name, description, preferred_channel, preferred_cli_tool_id, preferred_agent_id, preferred_provider_id, preferred_model, allowed_channels_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  insert.run(
    "builtin-preset-auto",
    "Otonom (Yönetici karar verir)",
    "Preset kısıtı olmadan yönetici ajan en uygun kanal, ajan ve modeli kendisi seçer.",
    "auto",
    null,
    null,
    null,
    null,
    JSON.stringify(["cli", "agent", "model"]),
  );

  insert.run(
    "builtin-preset-cursor",
    "Cursor CLI öncelikli",
    "Cursor CLI hazırsa öncelikli olarak makinedeki Cursor oturumuyla çalışır.",
    "cli",
    "cursor",
    null,
    null,
    null,
    JSON.stringify(["cli", "agent", "model"]),
  );

  insert.run(
    "builtin-preset-models",
    "Yalnızca Model / Ajan geçidi",
    "CLI araçlarını kullanmadan yalnızca yerel Ollama veya API modelleri + ajanlarla çalışır.",
    "agent",
    null,
    null,
    null,
    null,
    JSON.stringify(["agent", "model"]),
  );

  db.prepare(
    `INSERT INTO settings (key, value) VALUES ('default_presets_seeded', '1')
     ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now')`,
  ).run();
}
