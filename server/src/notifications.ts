import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";

export type NotificationKind =
  | "task_done"
  | "approval_required"
  | "recurring_due"
  | "info"
  | "error";

export type AppNotification = {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  sourceType: string | null;
  sourceId: string | null;
  read: boolean;
  createdAt: string;
};

type NotificationRow = {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  source_type: string | null;
  source_id: string | null;
  read: number;
  created_at: string;
};

type Listener = (notification: AppNotification) => void;
const listeners = new Set<Listener>();
const MAX_NOTIFICATIONS = 200;

function toNotification(row: NotificationRow): AppNotification {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    sourceType: row.source_type,
    sourceId: row.source_id,
    read: row.read === 1,
    createdAt: row.created_at,
  };
}

export function subscribeNotifications(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function createNotification(
  db: AppDatabase,
  input: {
    kind: NotificationKind;
    title: string;
    body?: string;
    sourceType?: string | null;
    sourceId?: string | null;
  },
): AppNotification {
  const id = randomUUID();
  const title = input.title.trim() || "Bildirim";
  const body = (input.body ?? "").trim();

  db.prepare(
    `INSERT INTO app_notifications (id, kind, title, body, source_type, source_id, read)
     VALUES (?, ?, ?, ?, ?, ?, 0)`,
  ).run(id, input.kind, title, body, input.sourceType ?? null, input.sourceId ?? null);

  db.prepare(
    `DELETE FROM app_notifications
     WHERE id NOT IN (
       SELECT id FROM app_notifications ORDER BY created_at DESC, rowid DESC LIMIT ?
     )`,
  ).run(MAX_NOTIFICATIONS);

  const row = db
    .prepare(
      `SELECT id, kind, title, body, source_type, source_id, read, created_at
       FROM app_notifications WHERE id = ?`,
    )
    .get(id) as NotificationRow;

  const notification = toNotification(row);
  for (const listener of listeners) {
    try {
      listener(notification);
    } catch {
      // ignore subscriber errors
    }
  }
  return notification;
}

export function listNotifications(
  db: AppDatabase,
  options?: { unreadOnly?: boolean; limit?: number },
): AppNotification[] {
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
  const rows = (
    options?.unreadOnly
      ? db
          .prepare(
            `SELECT id, kind, title, body, source_type, source_id, read, created_at
             FROM app_notifications WHERE read = 0
             ORDER BY created_at DESC, rowid DESC LIMIT ?`,
          )
          .all(limit)
      : db
          .prepare(
            `SELECT id, kind, title, body, source_type, source_id, read, created_at
             FROM app_notifications
             ORDER BY created_at DESC, rowid DESC LIMIT ?`,
          )
          .all(limit)
  ) as NotificationRow[];
  return rows.map(toNotification);
}

export function markNotificationRead(db: AppDatabase, id: string): boolean {
  const res = db.prepare("UPDATE app_notifications SET read = 1 WHERE id = ?").run(id);
  return Number(res.changes) > 0;
}

export function markAllNotificationsRead(db: AppDatabase): number {
  const res = db.prepare("UPDATE app_notifications SET read = 1 WHERE read = 0").run();
  return Number(res.changes);
}

export function clearNotifications(db: AppDatabase): number {
  const res = db.prepare("DELETE FROM app_notifications").run();
  return Number(res.changes);
}
