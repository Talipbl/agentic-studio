import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AppDatabase } from "./db.ts";
import { createInboxItem } from "./employees.ts";
import { enqueueJob } from "./job-queue.ts";
import { createNotification } from "./notifications.ts";
import { HttpError } from "./providers.ts";
import { recordMemoryItem } from "./rag.ts";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export type AssistantNote = {
  id: string;
  title: string;
  content: string;
  tags: string[];
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
};

export type TodoStatus = "open" | "done";
export type TodoPriority = "low" | "normal" | "high";

export type AssistantTodo = {
  id: string;
  title: string;
  notes: string;
  status: TodoStatus;
  priority: TodoPriority;
  dueAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type RecurringSchedule = "daily" | "weekdays" | "weekly" | "monthly";

export type RecurringTargetType = "notification" | "role_inbox" | "workflow";

export type AssistantRecurringTask = {
  id: string;
  title: string;
  description: string;
  schedule: RecurringSchedule;
  timeOfDay: string;
  enabled: boolean;
  targetType: RecurringTargetType;
  targetAgentId: string | null;
  targetWorkflowId: string | null;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CalendarSourceKind = "ics_url" | "ics_file" | "manual";

export type CalendarSource = {
  id: string;
  name: string;
  kind: CalendarSourceKind;
  sourceUri: string;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
};

export type CalendarEvent = {
  id: string;
  sourceId: string;
  sourceName: string;
  externalUid: string | null;
  title: string;
  description: string;
  location: string;
  startAt: string;
  endAt: string | null;
  allDay: boolean;
};

/* ------------------------------------------------------------------ */
/*  DB Row Shapes                                                      */
/* ------------------------------------------------------------------ */

type NoteRow = {
  id: string;
  title: string;
  content: string;
  tags_json: string;
  pinned: number;
  created_at: string;
  updated_at: string;
};

type TodoRow = {
  id: string;
  title: string;
  notes: string;
  status: TodoStatus;
  priority: TodoPriority;
  due_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
};

type RecurringRow = {
  id: string;
  title: string;
  description: string;
  schedule: string;
  time_of_day: string;
  enabled: number;
  target_type: string | null;
  target_agent_id: string | null;
  target_workflow_id: string | null;
  last_run_at: string | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
};

type CalendarSourceRow = {
  id: string;
  name: string;
  kind: CalendarSourceKind;
  source_uri: string;
  enabled: number;
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
};

type CalendarEventRow = {
  id: string;
  source_id: string;
  source_name: string;
  external_uid: string | null;
  title: string;
  description: string;
  location: string;
  start_at: string;
  end_at: string | null;
  all_day: number;
};

/* ------------------------------------------------------------------ */
/*  Notes                                                              */
/* ------------------------------------------------------------------ */

function parseTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch {
    return [];
  }
}

function normalizeTags(input: unknown): string[] {
  if (Array.isArray(input)) {
    return Array.from(
      new Set(
        input
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    );
  }
  if (typeof input === "string" && input.trim()) {
    return Array.from(
      new Set(
        input
          .split(/[,\s]+/)
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    );
  }
  return [];
}

function toNote(row: NoteRow): AssistantNote {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    tags: parseTags(row.tags_json),
    pinned: row.pinned === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function syncNoteFts(db: AppDatabase, note: AssistantNote): void {
  db.prepare("DELETE FROM assistant_notes_fts WHERE note_id = ?").run(note.id);
  db.prepare(
    "INSERT INTO assistant_notes_fts (note_id, title, content, tags) VALUES (?, ?, ?, ?)",
  ).run(note.id, note.title, note.content, note.tags.join(" "));
}

function buildFtsQuery(query: string): string | null {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t.replace(/"/g, "")}"*`).join(" OR ");
}

export function listNotes(db: AppDatabase, query?: string, limit = 100): AssistantNote[] {
  const cleanQuery = query?.trim() ?? "";
  if (cleanQuery) {
    return searchNotes(db, cleanQuery, limit);
  }
  const rows = db
    .prepare(
      `SELECT id, title, content, tags_json, pinned, created_at, updated_at
       FROM assistant_notes
       ORDER BY pinned DESC, updated_at DESC, rowid DESC
       LIMIT ?`,
    )
    .all(limit) as NoteRow[];
  return rows.map(toNote);
}

export function searchNotes(db: AppDatabase, query: string, limit = 20): AssistantNote[] {
  const clean = query.trim();
  if (!clean) {
    return listNotes(db, undefined, limit);
  }

  const ftsQuery = buildFtsQuery(clean);
  if (ftsQuery) {
    try {
      const rows = db
        .prepare(
          `SELECT n.id, n.title, n.content, n.tags_json, n.pinned, n.created_at, n.updated_at
           FROM assistant_notes_fts f
           JOIN assistant_notes n ON n.id = f.note_id
           WHERE assistant_notes_fts MATCH ?
           ORDER BY bm25(assistant_notes_fts), n.updated_at DESC
           LIMIT ?`,
        )
        .all(ftsQuery, limit) as NoteRow[];
      if (rows.length > 0) {
        return rows.map(toNote);
      }
    } catch {
      // fallback to LIKE
    }
  }

  const like = `%${clean.toLowerCase()}%`;
  const rows = db
    .prepare(
      `SELECT id, title, content, tags_json, pinned, created_at, updated_at
       FROM assistant_notes
       WHERE lower(title) LIKE ? OR lower(content) LIKE ? OR lower(tags_json) LIKE ?
       ORDER BY pinned DESC, updated_at DESC
       LIMIT ?`,
    )
    .all(like, like, like, limit) as NoteRow[];
  return rows.map(toNote);
}

export function getNote(db: AppDatabase, id: string): AssistantNote | null {
  const row = db
    .prepare(
      `SELECT id, title, content, tags_json, pinned, created_at, updated_at
       FROM assistant_notes WHERE id = ?`,
    )
    .get(id) as NoteRow | undefined;
  return row ? toNote(row) : null;
}

export function createNote(
  db: AppDatabase,
  input: { title?: unknown; content?: unknown; tags?: unknown; pinned?: unknown },
): AssistantNote {
  const content = typeof input.content === "string" ? input.content.trim() : "";
  const rawTitle = typeof input.title === "string" ? input.title.trim() : "";
  if (!rawTitle && !content) {
    throw new HttpError(400, "Not başlığı veya içeriği gereklidir.");
  }
  const title = rawTitle || content.split(/\r?\n/)[0].slice(0, 80) || "Not";
  const tags = normalizeTags(input.tags);
  const pinned = input.pinned === true ? 1 : 0;
  const id = randomUUID();

  db.prepare(
    `INSERT INTO assistant_notes (id, title, content, tags_json, pinned)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(id, title, content || title, JSON.stringify(tags), pinned);

  const note = getNote(db, id)!;
  syncNoteFts(db, note);

  // Sync to short-term memory so all agents/chats can also recall saved notes
  recordMemoryItem(db, {
    kind: "note",
    sourceId: note.id,
    title: `Not: ${note.title}`,
    content: note.tags.length > 0 ? `${note.content}\nEtiketler: ${note.tags.join(", ")}` : note.content,
  });

  return note;
}

export function updateNote(
  db: AppDatabase,
  id: string,
  input: { title?: unknown; content?: unknown; tags?: unknown; pinned?: unknown },
): AssistantNote | null {
  const existing = getNote(db, id);
  if (!existing) return null;

  const title =
    typeof input.title === "string" && input.title.trim() ? input.title.trim() : existing.title;
  const content = typeof input.content === "string" ? input.content.trim() : existing.content;
  const tags = input.tags !== undefined ? normalizeTags(input.tags) : existing.tags;
  const pinned = typeof input.pinned === "boolean" ? (input.pinned ? 1 : 0) : existing.pinned ? 1 : 0;

  db.prepare(
    `UPDATE assistant_notes
     SET title = ?, content = ?, tags_json = ?, pinned = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(title, content, JSON.stringify(tags), pinned, id);

  const updated = getNote(db, id)!;
  syncNoteFts(db, updated);
  return updated;
}

export function deleteNote(db: AppDatabase, id: string): boolean {
  db.prepare("DELETE FROM assistant_notes_fts WHERE note_id = ?").run(id);
  const res = db.prepare("DELETE FROM assistant_notes WHERE id = ?").run(id);
  return Number(res.changes) > 0;
}

/* ------------------------------------------------------------------ */
/*  Todos                                                              */
/* ------------------------------------------------------------------ */

function toTodo(row: TodoRow): AssistantTodo {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    status: row.status,
    priority: row.priority,
    dueAt: row.due_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizePriority(value: unknown): TodoPriority {
  if (value === "low" || value === "normal" || value === "high") {
    return value;
  }
  return "normal";
}

export function listTodos(db: AppDatabase, filter: "all" | "open" | "done" = "all"): AssistantTodo[] {
  const rows = (
    filter === "all"
      ? db
          .prepare(
            `SELECT id, title, notes, status, priority, due_at, completed_at, created_at, updated_at
             FROM assistant_todos
             ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END,
                      CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
                      COALESCE(due_at, '9999-12-31') ASC,
                      created_at DESC`,
          )
          .all()
      : db
          .prepare(
            `SELECT id, title, notes, status, priority, due_at, completed_at, created_at, updated_at
             FROM assistant_todos
             WHERE status = ?
             ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
                      COALESCE(due_at, '9999-12-31') ASC,
                      created_at DESC`,
          )
          .all(filter)
  ) as TodoRow[];
  return rows.map(toTodo);
}

export function getTodo(db: AppDatabase, id: string): AssistantTodo | null {
  const row = db
    .prepare(
      `SELECT id, title, notes, status, priority, due_at, completed_at, created_at, updated_at
       FROM assistant_todos WHERE id = ?`,
    )
    .get(id) as TodoRow | undefined;
  return row ? toTodo(row) : null;
}

export function createTodo(
  db: AppDatabase,
  input: { title?: unknown; notes?: unknown; priority?: unknown; dueAt?: unknown },
): AssistantTodo {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) {
    throw new HttpError(400, "Yapılacak başlığı gereklidir.");
  }
  const notes = typeof input.notes === "string" ? input.notes.trim() : "";
  const priority = normalizePriority(input.priority);
  const dueAt = typeof input.dueAt === "string" && input.dueAt.trim() ? input.dueAt.trim() : null;
  const id = randomUUID();

  db.prepare(
    `INSERT INTO assistant_todos (id, title, notes, status, priority, due_at)
     VALUES (?, ?, ?, 'open', ?, ?)`,
  ).run(id, title, notes, priority, dueAt);

  return getTodo(db, id)!;
}

export function updateTodo(
  db: AppDatabase,
  id: string,
  input: { title?: unknown; notes?: unknown; status?: unknown; priority?: unknown; dueAt?: unknown },
): AssistantTodo | null {
  const existing = getTodo(db, id);
  if (!existing) return null;

  const title =
    typeof input.title === "string" && input.title.trim() ? input.title.trim() : existing.title;
  const notes = typeof input.notes === "string" ? input.notes.trim() : existing.notes;
  const status: TodoStatus =
    input.status === "open" || input.status === "done" ? input.status : existing.status;
  const priority = input.priority !== undefined ? normalizePriority(input.priority) : existing.priority;
  const dueAt =
    input.dueAt === null
      ? null
      : typeof input.dueAt === "string"
        ? input.dueAt.trim() || null
        : existing.dueAt;
  const completedAt =
    status === "done" ? existing.completedAt ?? new Date().toISOString() : null;

  db.prepare(
    `UPDATE assistant_todos
     SET title = ?, notes = ?, status = ?, priority = ?, due_at = ?, completed_at = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(title, notes, status, priority, dueAt, completedAt, id);

  return getTodo(db, id);
}

export function toggleTodo(db: AppDatabase, id: string): AssistantTodo | null {
  const existing = getTodo(db, id);
  if (!existing) return null;
  return updateTodo(db, id, { status: existing.status === "open" ? "done" : "open" });
}

export function completeTodoByIdOrTitle(
  db: AppDatabase,
  input: { id?: string; title?: string },
): AssistantTodo | null {
  if (input.id?.trim()) {
    const found = getTodo(db, input.id.trim());
    if (found) return updateTodo(db, found.id, { status: "done" });
  }
  if (input.title?.trim()) {
    const like = `%${input.title.trim().toLowerCase()}%`;
    const row = db
      .prepare(
        `SELECT id FROM assistant_todos
         WHERE status = 'open' AND lower(title) LIKE ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(like) as { id: string } | undefined;
    if (row) return updateTodo(db, row.id, { status: "done" });
  }
  return null;
}

export function deleteTodo(db: AppDatabase, id: string): boolean {
  const res = db.prepare("DELETE FROM assistant_todos WHERE id = ?").run(id);
  return Number(res.changes) > 0;
}

/* ------------------------------------------------------------------ */
/*  Recurring Tasks                                                    */
/* ------------------------------------------------------------------ */

function normalizeSchedule(value: unknown): RecurringSchedule {
  if (value === "daily" || value === "weekdays" || value === "weekly" || value === "monthly") {
    return value;
  }
  return "daily";
}

function normalizeTimeOfDay(value: unknown): string {
  if (typeof value === "string" && /^\d{1,2}:\d{2}$/.test(value.trim())) {
    const [h, m] = value.trim().split(":").map(Number);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    }
  }
  return "09:00";
}

export function computeNextRunAt(
  schedule: RecurringSchedule,
  timeOfDay: string,
  fromDate = new Date(),
): string {
  const [hours, minutes] = timeOfDay.split(":").map(Number);
  const candidate = new Date(fromDate.getTime());
  candidate.setSeconds(0, 0);
  candidate.setHours(hours, minutes, 0, 0);

  if (candidate.getTime() <= fromDate.getTime()) {
    if (schedule === "daily") {
      candidate.setDate(candidate.getDate() + 1);
    } else if (schedule === "weekdays") {
      candidate.setDate(candidate.getDate() + 1);
    } else if (schedule === "weekly") {
      candidate.setDate(candidate.getDate() + 7);
    } else if (schedule === "monthly") {
      candidate.setMonth(candidate.getMonth() + 1);
    }
  }

  if (schedule === "weekdays") {
    while (candidate.getDay() === 0 || candidate.getDay() === 6) {
      candidate.setDate(candidate.getDate() + 1);
    }
  }

  return candidate.toISOString();
}

function normalizeTargetType(raw: unknown): RecurringTargetType {
  if (raw === "role_inbox" || raw === "workflow") return raw;
  return "notification";
}

function toRecurring(row: RecurringRow): AssistantRecurringTask {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    schedule: normalizeSchedule(row.schedule),
    timeOfDay: row.time_of_day,
    enabled: row.enabled === 1,
    targetType: normalizeTargetType(row.target_type),
    targetAgentId: row.target_agent_id ?? null,
    targetWorkflowId: row.target_workflow_id ?? null,
    lastRunAt: row.last_run_at,
    nextRunAt: row.next_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const RECURRING_COLUMNS =
  "id, title, description, schedule, time_of_day, enabled, target_type, target_agent_id, target_workflow_id, last_run_at, next_run_at, created_at, updated_at";

export function listRecurringTasks(db: AppDatabase): AssistantRecurringTask[] {
  const rows = db
    .prepare(
      `SELECT ${RECURRING_COLUMNS}
       FROM assistant_recurring_tasks
       ORDER BY enabled DESC, COALESCE(next_run_at, '9999-12-31') ASC`,
    )
    .all() as RecurringRow[];
  return rows.map(toRecurring);
}

export function getRecurringTask(db: AppDatabase, id: string): AssistantRecurringTask | null {
  const row = db
    .prepare(
      `SELECT ${RECURRING_COLUMNS}
       FROM assistant_recurring_tasks WHERE id = ?`,
    )
    .get(id) as RecurringRow | undefined;
  return row ? toRecurring(row) : null;
}

export function createRecurringTask(
  db: AppDatabase,
  input: {
    title?: unknown;
    description?: unknown;
    schedule?: unknown;
    timeOfDay?: unknown;
    enabled?: unknown;
    targetType?: unknown;
    targetAgentId?: unknown;
    targetWorkflowId?: unknown;
  },
): AssistantRecurringTask {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) {
    throw new HttpError(400, "Tekrarlayan görev başlığı gereklidir.");
  }
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const schedule = normalizeSchedule(input.schedule);
  const timeOfDay = normalizeTimeOfDay(input.timeOfDay);
  const enabled = input.enabled === false ? 0 : 1;
  const targetType = normalizeTargetType(input.targetType);
  const targetAgentId =
    typeof input.targetAgentId === "string" && input.targetAgentId.trim() ? input.targetAgentId.trim() : null;
  const targetWorkflowId =
    typeof input.targetWorkflowId === "string" && input.targetWorkflowId.trim()
      ? input.targetWorkflowId.trim()
      : null;
  const nextRunAt = computeNextRunAt(schedule, timeOfDay);
  const id = randomUUID();

  db.prepare(
    `INSERT INTO assistant_recurring_tasks
       (id, title, description, schedule, time_of_day, enabled, target_type, target_agent_id, target_workflow_id, next_run_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, title, description, schedule, timeOfDay, enabled, targetType, targetAgentId, targetWorkflowId, nextRunAt);

  return getRecurringTask(db, id)!;
}

export function updateRecurringTask(
  db: AppDatabase,
  id: string,
  input: {
    title?: unknown;
    description?: unknown;
    schedule?: unknown;
    timeOfDay?: unknown;
    enabled?: unknown;
    targetType?: unknown;
    targetAgentId?: unknown;
    targetWorkflowId?: unknown;
  },
): AssistantRecurringTask | null {
  const existing = getRecurringTask(db, id);
  if (!existing) return null;

  const title =
    typeof input.title === "string" && input.title.trim() ? input.title.trim() : existing.title;
  const description =
    typeof input.description === "string" ? input.description.trim() : existing.description;
  const schedule = input.schedule !== undefined ? normalizeSchedule(input.schedule) : existing.schedule;
  const timeOfDay =
    input.timeOfDay !== undefined ? normalizeTimeOfDay(input.timeOfDay) : existing.timeOfDay;
  const enabled = typeof input.enabled === "boolean" ? (input.enabled ? 1 : 0) : existing.enabled ? 1 : 0;
  const targetType = input.targetType !== undefined ? normalizeTargetType(input.targetType) : existing.targetType;
  const targetAgentId =
    input.targetAgentId !== undefined
      ? typeof input.targetAgentId === "string" && input.targetAgentId.trim()
        ? input.targetAgentId.trim()
        : null
      : existing.targetAgentId;
  const targetWorkflowId =
    input.targetWorkflowId !== undefined
      ? typeof input.targetWorkflowId === "string" && input.targetWorkflowId.trim()
        ? input.targetWorkflowId.trim()
        : null
      : existing.targetWorkflowId;
  const nextRunAt = computeNextRunAt(schedule, timeOfDay);

  db.prepare(
    `UPDATE assistant_recurring_tasks
     SET title = ?, description = ?, schedule = ?, time_of_day = ?, enabled = ?,
         target_type = ?, target_agent_id = ?, target_workflow_id = ?,
         next_run_at = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(
    title,
    description,
    schedule,
    timeOfDay,
    enabled,
    targetType,
    targetAgentId,
    targetWorkflowId,
    nextRunAt,
    id,
  );

  return getRecurringTask(db, id);
}

export function runRecurringTaskNow(
  db: AppDatabase,
  id: string,
): { task: AssistantRecurringTask; todo: AssistantTodo; inboxItemId?: string; jobId?: string } | null {
  const existing = getRecurringTask(db, id);
  if (!existing) return null;

  const now = new Date();
  const nextRunAt = computeNextRunAt(existing.schedule, existing.timeOfDay, new Date(now.getTime() + 60_000));

  db.prepare(
    `UPDATE assistant_recurring_tasks
     SET last_run_at = ?, next_run_at = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(now.toISOString(), nextRunAt, id);

  const todo = createTodo(db, {
    title: existing.title,
    notes: existing.description || `Tekrarlayan görev (${existing.schedule}, ${existing.timeOfDay})`,
    priority: "normal",
    dueAt: now.toISOString().slice(0, 10),
  });

  let inboxItemId: string | undefined;
  let jobId: string | undefined;

  if (existing.targetType === "role_inbox" && existing.targetAgentId) {
    try {
      const item = createInboxItem(db, {
        agentId: existing.targetAgentId,
        title: existing.title,
        description: existing.description,
        sourceType: "recurring",
        sourceId: existing.id,
        workflowId: existing.targetWorkflowId,
      });
      inboxItemId = item.id;
      const job = enqueueJob(db, {
        kind: "employee_task",
        payload: { inboxItemId: item.id, agentId: existing.targetAgentId },
      });
      jobId = job.id;
    } catch {
      // Ajan silindiyse bildirim yine de üretilir.
    }
  } else if (existing.targetType === "workflow" && existing.targetWorkflowId) {
    const job = enqueueJob(db, {
      kind: "workflow_run",
      payload: {
        workflowId: existing.targetWorkflowId,
        input: existing.description || existing.title,
        sourceId: existing.id,
      },
    });
    jobId = job.id;
  }

  createNotification(db, {
    kind: "recurring_due",
    title: `Tekrarlayan görev: ${existing.title}`,
    body:
      existing.targetType === "role_inbox"
        ? "Ajan iş kutusuna eklendi."
        : existing.targetType === "workflow"
          ? "İş akışı kuyruğa alındı."
          : "Yapılacaklar listesine eklendi.",
    sourceType: "recurring",
    sourceId: existing.id,
  });

  return { task: getRecurringTask(db, id)!, todo, inboxItemId, jobId };
}

export function checkDueRecurringTasks(db: AppDatabase): number {
  const nowIso = new Date().toISOString();
  const dueRows = db
    .prepare(
      `SELECT id FROM assistant_recurring_tasks
       WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?`,
    )
    .all(nowIso) as Array<{ id: string }>;

  let triggered = 0;
  for (const row of dueRows) {
    if (runRecurringTaskNow(db, row.id)) {
      triggered++;
    }
  }
  return triggered;
}

export function deleteRecurringTask(db: AppDatabase, id: string): boolean {
  const res = db.prepare("DELETE FROM assistant_recurring_tasks WHERE id = ?").run(id);
  return Number(res.changes) > 0;
}

/* ------------------------------------------------------------------ */
/*  Optional Calendar (ICS URL / Local ICS File / Manual)              */
/* ------------------------------------------------------------------ */

function toCalendarSource(row: CalendarSourceRow): CalendarSource {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    sourceUri: row.source_uri,
    enabled: row.enabled === 1,
    lastSyncedAt: row.last_synced_at,
    lastError: row.last_error,
    createdAt: row.created_at,
  };
}

function toCalendarEvent(row: CalendarEventRow): CalendarEvent {
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceName: row.source_name,
    externalUid: row.external_uid,
    title: row.title,
    description: row.description,
    location: row.location,
    startAt: row.start_at,
    endAt: row.end_at,
    allDay: row.all_day === 1,
  };
}

type ParsedIcsEvent = {
  uid: string | null;
  title: string;
  description: string;
  location: string;
  startAt: string;
  endAt: string | null;
  allDay: boolean;
};

function unescapeIcsText(value: string): string {
  return value
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();
}

function parseIcsDate(raw: string): { iso: string; allDay: boolean } | null {
  const clean = raw.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(clean);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    return { iso: `${y}-${m}-${d}T00:00:00.000Z`, allDay: true };
  }
  const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(clean);
  if (dateTime) {
    const [, y, m, d, hh, mm, ss, z] = dateTime;
    const iso = z
      ? `${y}-${m}-${d}T${hh}:${mm}:${ss}.000Z`
      : new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)).toISOString();
    return { iso, allDay: false };
  }
  const parsed = new Date(clean);
  if (!Number.isNaN(parsed.getTime())) {
    return { iso: parsed.toISOString(), allDay: false };
  }
  return null;
}

export function parseIcsContent(icsText: string): ParsedIcsEvent[] {
  // Unfold RFC 5545 folded lines (CRLF/LF followed by single space or tab)
  const unfolded = icsText.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);

  const events: ParsedIcsEvent[] = [];
  let inEvent = false;
  let current: Partial<ParsedIcsEvent> = {};

  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      inEvent = true;
      current = { uid: null, title: "", description: "", location: "", allDay: false };
      continue;
    }
    if (line === "END:VEVENT") {
      if (inEvent && current.startAt) {
        events.push({
          uid: current.uid ?? null,
          title: current.title || "(Başlıksız etkinlik)",
          description: current.description ?? "",
          location: current.location ?? "",
          startAt: current.startAt,
          endAt: current.endAt ?? null,
          allDay: Boolean(current.allDay),
        });
      }
      inEvent = false;
      current = {};
      continue;
    }
    if (!inEvent) continue;

    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const keyPart = line.slice(0, colonIdx).toUpperCase();
    const valPart = line.slice(colonIdx + 1);
    const propName = keyPart.split(";")[0];

    if (propName === "UID") {
      current.uid = valPart.trim();
    } else if (propName === "SUMMARY") {
      current.title = unescapeIcsText(valPart);
    } else if (propName === "DESCRIPTION") {
      current.description = unescapeIcsText(valPart);
    } else if (propName === "LOCATION") {
      current.location = unescapeIcsText(valPart);
    } else if (propName === "DTSTART") {
      const parsed = parseIcsDate(valPart);
      if (parsed) {
        current.startAt = parsed.iso;
        current.allDay = parsed.allDay || keyPart.includes("VALUE=DATE");
      }
    } else if (propName === "DTEND") {
      const parsed = parseIcsDate(valPart);
      if (parsed) {
        current.endAt = parsed.iso;
      }
    }
  }

  return events;
}

export function listCalendarSources(db: AppDatabase): CalendarSource[] {
  const rows = db
    .prepare(
      `SELECT id, name, kind, source_uri, enabled, last_synced_at, last_error, created_at
       FROM assistant_calendar_sources ORDER BY created_at DESC`,
    )
    .all() as CalendarSourceRow[];
  return rows.map(toCalendarSource);
}

export function getCalendarSource(db: AppDatabase, id: string): CalendarSource | null {
  const row = db
    .prepare(
      `SELECT id, name, kind, source_uri, enabled, last_synced_at, last_error, created_at
       FROM assistant_calendar_sources WHERE id = ?`,
    )
    .get(id) as CalendarSourceRow | undefined;
  return row ? toCalendarSource(row) : null;
}

export async function syncCalendarSource(
  db: AppDatabase,
  id: string,
): Promise<{ source: CalendarSource; imported: number }> {
  const source = getCalendarSource(db, id);
  if (!source) {
    throw new HttpError(404, "Takvim kaynağı bulunamadı.");
  }

  if (source.kind === "manual") {
    db.prepare(
      `UPDATE assistant_calendar_sources SET last_synced_at = datetime('now'), last_error = NULL WHERE id = ?`,
    ).run(id);
    return { source: getCalendarSource(db, id)!, imported: 0 };
  }

  let icsText = "";
  try {
    if (source.kind === "ics_url") {
      const res = await fetch(source.sourceUri, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      icsText = await res.text();
    } else if (source.kind === "ics_file") {
      icsText = await readFile(source.sourceUri, "utf8");
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Takvim okunamadı.";
    db.prepare("UPDATE assistant_calendar_sources SET last_error = ? WHERE id = ?").run(message, id);
    throw new HttpError(400, `Takvim senkronizasyonu başarısız: ${message}`);
  }

  const parsed = parseIcsContent(icsText);
  db.exec("BEGIN TRANSACTION;");
  try {
    db.prepare("DELETE FROM assistant_calendar_events WHERE source_id = ?").run(id);
    const insert = db.prepare(
      `INSERT INTO assistant_calendar_events
       (id, source_id, external_uid, title, description, location, start_at, end_at, all_day)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const ev of parsed) {
      insert.run(
        randomUUID(),
        id,
        ev.uid,
        ev.title,
        ev.description,
        ev.location,
        ev.startAt,
        ev.endAt,
        ev.allDay ? 1 : 0,
      );
    }
    db.prepare(
      `UPDATE assistant_calendar_sources
       SET last_synced_at = datetime('now'), last_error = NULL
       WHERE id = ?`,
    ).run(id);
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }

  return { source: getCalendarSource(db, id)!, imported: parsed.length };
}

export async function createCalendarSource(
  db: AppDatabase,
  input: { name?: unknown; kind?: unknown; sourceUri?: unknown },
): Promise<{ source: CalendarSource; imported: number }> {
  const kind = input.kind;
  if (kind !== "ics_url" && kind !== "ics_file" && kind !== "manual") {
    throw new HttpError(400, "Geçerli takvim türü seçin (ics_url, ics_file veya manual).");
  }
  const sourceUri = typeof input.sourceUri === "string" ? input.sourceUri.trim() : "";
  if (kind === "ics_url" && !/^https?:\/\//i.test(sourceUri)) {
    throw new HttpError(400, "ICS URL http:// veya https:// ile başlamalıdır.");
  }
  if (kind === "ics_file" && !sourceUri) {
    throw new HttpError(400, "Yerel .ics dosya yolu gereklidir.");
  }
  const name =
    typeof input.name === "string" && input.name.trim()
      ? input.name.trim()
      : kind === "manual"
        ? "Yerel Takvim"
        : "Takvim";

  const id = randomUUID();
  db.prepare(
    `INSERT INTO assistant_calendar_sources (id, name, kind, source_uri, enabled)
     VALUES (?, ?, ?, ?, 1)`,
  ).run(id, name, kind, sourceUri);

  if (kind !== "manual") {
    try {
      return await syncCalendarSource(db, id);
    } catch (error) {
      // Keep source so user sees error and can retry or delete
      return { source: getCalendarSource(db, id)!, imported: 0 };
    }
  }

  return { source: getCalendarSource(db, id)!, imported: 0 };
}

export function deleteCalendarSource(db: AppDatabase, id: string): boolean {
  const res = db.prepare("DELETE FROM assistant_calendar_sources WHERE id = ?").run(id);
  return Number(res.changes) > 0;
}

export function ensureManualCalendarSource(db: AppDatabase): CalendarSource {
  const existing = db
    .prepare(
      `SELECT id, name, kind, source_uri, enabled, last_synced_at, last_error, created_at
       FROM assistant_calendar_sources WHERE kind = 'manual' LIMIT 1`,
    )
    .get() as CalendarSourceRow | undefined;
  if (existing) return toCalendarSource(existing);

  const id = randomUUID();
  db.prepare(
    `INSERT INTO assistant_calendar_sources (id, name, kind, source_uri, enabled, last_synced_at)
     VALUES (?, 'Yerel Takvim', 'manual', '', 1, datetime('now'))`,
  ).run(id);
  return getCalendarSource(db, id)!;
}

export function createManualCalendarEvent(
  db: AppDatabase,
  input: {
    sourceId?: unknown;
    title?: unknown;
    description?: unknown;
    location?: unknown;
    startAt?: unknown;
    endAt?: unknown;
    allDay?: unknown;
  },
): CalendarEvent {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) {
    throw new HttpError(400, "Etkinlik başlığı gereklidir.");
  }
  const rawStart = typeof input.startAt === "string" ? input.startAt.trim() : "";
  const startParsed = new Date(rawStart);
  if (!rawStart || Number.isNaN(startParsed.getTime())) {
    throw new HttpError(400, "Geçerli bir başlangıç tarihi/saati gereklidir.");
  }

  let sourceId = typeof input.sourceId === "string" && input.sourceId.trim() ? input.sourceId.trim() : "";
  if (!sourceId || !getCalendarSource(db, sourceId)) {
    sourceId = ensureManualCalendarSource(db).id;
  }

  const endAt =
    typeof input.endAt === "string" && input.endAt.trim() && !Number.isNaN(new Date(input.endAt).getTime())
      ? new Date(input.endAt).toISOString()
      : null;
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const location = typeof input.location === "string" ? input.location.trim() : "";
  const allDay = input.allDay === true ? 1 : 0;

  const id = randomUUID();
  db.prepare(
    `INSERT INTO assistant_calendar_events
     (id, source_id, external_uid, title, description, location, start_at, end_at, all_day)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
  ).run(id, sourceId, title, description, location, startParsed.toISOString(), endAt, allDay);

  const row = db
    .prepare(
      `SELECT e.id, e.source_id, s.name AS source_name, e.external_uid, e.title, e.description, e.location, e.start_at, e.end_at, e.all_day
       FROM assistant_calendar_events e
       JOIN assistant_calendar_sources s ON s.id = e.source_id
       WHERE e.id = ?`,
    )
    .get(id) as CalendarEventRow;
  return toCalendarEvent(row);
}

export function deleteCalendarEvent(db: AppDatabase, id: string): boolean {
  const res = db.prepare("DELETE FROM assistant_calendar_events WHERE id = ?").run(id);
  return Number(res.changes) > 0;
}

export function listUpcomingEvents(
  db: AppDatabase,
  options?: { days?: number; limit?: number; includePastHours?: number },
): { connected: boolean; sourceCount: number; events: CalendarEvent[] } {
  const sources = listCalendarSources(db).filter((s) => s.enabled);
  if (sources.length === 0) {
    return { connected: false, sourceCount: 0, events: [] };
  }

  const days = Math.min(Math.max(options?.days ?? 14, 1), 180);
  const limit = Math.min(Math.max(options?.limit ?? 40, 1), 200);
  const pastHours = options?.includePastHours ?? 2;

  const now = new Date();
  const fromIso = new Date(now.getTime() - pastHours * 3600_000).toISOString();
  const toIso = new Date(now.getTime() + days * 86_400_000).toISOString();

  const rows = db
    .prepare(
      `SELECT e.id, e.source_id, s.name AS source_name, e.external_uid, e.title, e.description, e.location, e.start_at, e.end_at, e.all_day
       FROM assistant_calendar_events e
       JOIN assistant_calendar_sources s ON s.id = e.source_id
       WHERE s.enabled = 1 AND e.start_at >= ? AND e.start_at <= ?
       ORDER BY e.start_at ASC
       LIMIT ?`,
    )
    .all(fromIso, toIso, limit) as CalendarEventRow[];

  return {
    connected: true,
    sourceCount: sources.length,
    events: rows.map(toCalendarEvent),
  };
}

export function buildAssistantContextBlock(db: AppDatabase): string {
  const notes = listNotes(db, undefined, 15);
  const todos = listTodos(db, "open").slice(0, 20);
  const recurring = listRecurringTasks(db).slice(0, 10);
  const calendar = listUpcomingEvents(db, { days: 14, limit: 15 });

  const sections: string[] = [
    "### Kişisel Asistan Güncel Verileri",
  ];

  if (notes.length > 0) {
    sections.push(
      "**Kayıtlı Notlar:**\n" +
        notes
          .map((n) => `- [${n.title}] (${n.updatedAt})${n.tags.length ? ` #${n.tags.join(" #")}` : ""}: ${n.content}`)
          .join("\n"),
    );
  } else {
    sections.push("**Kayıtlı Notlar:** (Henüz not yok)");
  }

  if (todos.length > 0) {
    sections.push(
      "**Açık Yapılacaklar:**\n" +
        todos
          .map((t) => `- [ ] ${t.title} (id: ${t.id}, öncelik: ${t.priority}${t.dueAt ? `, tarih: ${t.dueAt}` : ""})${t.notes ? ` — ${t.notes}` : ""}`)
          .join("\n"),
    );
  } else {
    sections.push("**Açık Yapılacaklar:** (Açık görev yok)");
  }

  if (recurring.length > 0) {
    sections.push(
      "**Tekrarlayan Görevler:**\n" +
        recurring
          .map((r) => `- [${r.enabled ? "aktif" : "pasif"}] ${r.title} (${r.schedule} · ${r.timeOfDay})`)
          .join("\n"),
    );
  }

  if (!calendar.connected) {
    sections.push("**Takvim:** Bağlı takvim yok.");
  } else if (calendar.events.length === 0) {
    sections.push("**Takvim (14 gün):** Yaklaşan etkinlik yok.");
  } else {
    sections.push(
      "**Yaklaşan Takvim Etkinlikleri:**\n" +
        calendar.events
          .map((ev) => `- ${ev.startAt} · ${ev.title}${ev.location ? ` @ ${ev.location}` : ""} [${ev.sourceName}]`)
          .join("\n"),
    );
  }

  sections.push(
    [
      "### Kişisel Asistan Eylem Protokolü",
      "Kullanıcı bir not kaydetmeni, yapılacak eklemeni/tamamlamanı veya tekrarlayan görev eklemeni isterse, yanıtının sonuna her eylem için ayrı bir ```assistant_action JSON bloğu ekle:",
      '- Not kaydet: ```assistant_action\n{"tool":"save_note","args":{"title":"Başlık","content":"İçerik","tags":["etiket"]}}\n```',
      '- Yapılacak ekle: ```assistant_action\n{"tool":"add_todo","args":{"title":"Görev","priority":"normal","dueAt":"YYYY-MM-DD"}}\n```',
      '- Yapılacağı tamamla: ```assistant_action\n{"tool":"complete_todo","args":{"title":"Görev"}}\n```',
      '- Tekrarlayan görev ekle: ```assistant_action\n{"tool":"manage_recurring","args":{"action":"add","title":"Görev","schedule":"daily","timeOfDay":"09:00"}}\n```',
      "Yalnızca kullanıcı açıkça kaydetme/ekleme/tamamlama istediğinde bu blokları ekle. Hatırlama veya listeleme sorularında yukarıdaki verileri ve kısa bellek bağlamını kullanarak doğrudan yanıt ver.",
    ].join("\n"),
  );

  return sections.join("\n\n");
}

export type ParsedAssistantAction = {
  tool: "save_note" | "add_todo" | "complete_todo" | "manage_recurring";
  args: Record<string, unknown>;
};

const ALLOWED_CLI_ACTIONS = new Set([
  "save_note",
  "add_todo",
  "complete_todo",
  "manage_recurring",
]);

export function parseAssistantActions(text: string): {
  actions: ParsedAssistantAction[];
  cleanedText: string;
} {
  const actions: ParsedAssistantAction[] = [];
  const regex = /```assistant_action\s*([\s\S]*?)```/gi;
  const cleanedText = text
    .replace(regex, (_match, jsonBody: string) => {
      try {
        const parsed = JSON.parse(jsonBody.trim()) as { tool?: unknown; args?: unknown };
        if (
          typeof parsed.tool === "string" &&
          ALLOWED_CLI_ACTIONS.has(parsed.tool) &&
          parsed.args &&
          typeof parsed.args === "object" &&
          !Array.isArray(parsed.args)
        ) {
          actions.push({
            tool: parsed.tool as ParsedAssistantAction["tool"],
            args: parsed.args as Record<string, unknown>,
          });
        }
      } catch {
        // ignore malformed block
      }
      return "";
    })
    .trim();

  return { actions, cleanedText };
}
