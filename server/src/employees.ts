import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { HttpError } from "./providers.ts";

export type RoleInboxStatus =
  | "pending"
  | "in_progress"
  | "needs_approval"
  | "completed"
  | "rejected"
  | "failed";

export type RoleInboxPriority = "low" | "normal" | "high";

export type RoleInboxItemView = {
  id: string;
  agentId: string;
  agentName: string | null;
  title: string;
  description: string;
  status: RoleInboxStatus;
  priority: RoleInboxPriority;
  sourceType: string;
  sourceId: string | null;
  workflowId: string | null;
  jobId: string | null;
  output: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

type InboxRow = {
  id: string;
  agent_id: string;
  agent_name: string | null;
  title: string;
  description: string;
  status: string;
  priority: string;
  source_type: string;
  source_id: string | null;
  workflow_id: string | null;
  job_id: string | null;
  output: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

const VALID_STATUSES: RoleInboxStatus[] = [
  "pending",
  "in_progress",
  "needs_approval",
  "completed",
  "rejected",
  "failed",
];

const VALID_PRIORITIES: RoleInboxPriority[] = ["low", "normal", "high"];

function toView(row: InboxRow): RoleInboxItemView {
  return {
    id: row.id,
    agentId: row.agent_id,
    agentName: row.agent_name ?? null,
    title: row.title,
    description: row.description,
    status: row.status as RoleInboxStatus,
    priority: row.priority as RoleInboxPriority,
    sourceType: row.source_type,
    sourceId: row.source_id,
    workflowId: row.workflow_id,
    jobId: row.job_id,
    output: row.output,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

const SELECT_SQL = `
  SELECT r.id, r.agent_id, a.name AS agent_name, r.title, r.description,
         r.status, r.priority, r.source_type, r.source_id, r.workflow_id,
         r.job_id, r.output, r.error, r.created_at, r.updated_at, r.completed_at
  FROM role_inbox_items r
  LEFT JOIN agents a ON a.id = r.agent_id
`;

export function listInboxItems(
  db: AppDatabase,
  opts?: { agentId?: string; status?: RoleInboxStatus; limit?: number },
): RoleInboxItemView[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts?.agentId) {
    where.push("r.agent_id = ?");
    params.push(opts.agentId);
  }
  if (opts?.status) {
    where.push("r.status = ?");
    params.push(opts.status);
  }
  const limit = Math.max(1, Math.min(200, opts?.limit ?? 100));
  params.push(limit);
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db
    .prepare(`${SELECT_SQL} ${clause} ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`)
    .all(...params) as InboxRow[];
  return rows.map(toView);
}

export function getInboxItem(db: AppDatabase, id: string): RoleInboxItemView | null {
  const row = db.prepare(`${SELECT_SQL} WHERE r.id = ?`).get(id) as InboxRow | undefined;
  return row ? toView(row) : null;
}

export function createInboxItem(
  db: AppDatabase,
  input: {
    agentId: string;
    title: string;
    description?: string;
    priority?: RoleInboxPriority;
    sourceType?: string;
    sourceId?: string | null;
    workflowId?: string | null;
    jobId?: string | null;
    requiresApproval?: boolean;
  },
): RoleInboxItemView {
  const agentId = input.agentId.trim();
  const title = input.title.trim();
  if (!agentId) throw new HttpError(400, "Ajan seçilmelidir.");
  if (!title) throw new HttpError(400, "Görev başlığı boş olamaz.");
  const agent = db.prepare("SELECT id FROM agents WHERE id = ?").get(agentId);
  if (!agent) throw new HttpError(404, "Ajan bulunamadı.");

  const priority: RoleInboxPriority = VALID_PRIORITIES.includes(input.priority as RoleInboxPriority)
    ? (input.priority as RoleInboxPriority)
    : "normal";
  const status: RoleInboxStatus = input.requiresApproval ? "needs_approval" : "pending";
  const id = randomUUID();

  db.prepare(
    `INSERT INTO role_inbox_items
       (id, agent_id, title, description, status, priority, source_type, source_id, workflow_id, job_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    agentId,
    title,
    (input.description ?? "").trim(),
    status,
    priority,
    input.sourceType ?? "manual",
    input.sourceId ?? null,
    input.workflowId ?? null,
    input.jobId ?? null,
  );

  return getInboxItem(db, id)!;
}

export function updateInboxItemStatus(
  db: AppDatabase,
  id: string,
  status: RoleInboxStatus,
  extra?: { output?: string | null; error?: string | null; jobId?: string | null },
): RoleInboxItemView | null {
  if (!VALID_STATUSES.includes(status)) {
    throw new HttpError(400, `Geçersiz iş kutusu durumu: ${status}`);
  }
  const existing = getInboxItem(db, id);
  if (!existing) return null;

  const isDone = status === "completed" || status === "rejected" || status === "failed";
  db.prepare(
    `UPDATE role_inbox_items
       SET status = ?,
           output = COALESCE(?, output),
           error = COALESCE(?, error),
           job_id = COALESCE(?, job_id),
           updated_at = datetime('now'),
           completed_at = CASE WHEN ? THEN datetime('now') ELSE completed_at END
     WHERE id = ?`,
  ).run(
    status,
    extra?.output ?? null,
    extra?.error ?? null,
    extra?.jobId ?? null,
    isDone ? 1 : 0,
    id,
  );
  return getInboxItem(db, id);
}

export function approveInboxItem(
  db: AppDatabase,
  id: string,
  approved: boolean,
): RoleInboxItemView | null {
  const existing = getInboxItem(db, id);
  if (!existing) return null;
  const nextStatus: RoleInboxStatus = approved ? "pending" : "rejected";
  return updateInboxItemStatus(db, id, nextStatus, {
    output: approved ? "İstisna onaylandı; iş kuyruğa alınmaya hazır." : "İstisna reddedildi.",
  });
}

export function deleteInboxItem(db: AppDatabase, id: string): boolean {
  const res = db.prepare("DELETE FROM role_inbox_items WHERE id = ?").run(id);
  return Number(res.changes ?? 0) > 0;
}

export function getInboxCountsByAgent(
  db: AppDatabase,
): Record<string, { pending: number; needsApproval: number; inProgress: number; total: number }> {
  const rows = db
    .prepare(
      `SELECT agent_id,
              SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN status = 'needs_approval' THEN 1 ELSE 0 END) AS needs_approval,
              SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress,
              COUNT(*) AS total
       FROM role_inbox_items
       GROUP BY agent_id`,
    )
    .all() as Array<{
    agent_id: string;
    pending: number;
    needs_approval: number;
    in_progress: number;
    total: number;
  }>;
  const result: Record<string, { pending: number; needsApproval: number; inProgress: number; total: number }> = {};
  for (const r of rows) {
    result[r.agent_id] = {
      pending: Number(r.pending ?? 0),
      needsApproval: Number(r.needs_approval ?? 0),
      inProgress: Number(r.in_progress ?? 0),
      total: Number(r.total ?? 0),
    };
  }
  return result;
}
