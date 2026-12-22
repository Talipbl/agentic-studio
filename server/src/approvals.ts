import { randomUUID } from "node:crypto";
import type { ToolName } from "./agents.ts";
import type { AppDatabase } from "./db.ts";

type PendingApproval = {
  id: string;
  chatId: string;
  toolName: ToolName;
  args: Record<string, unknown>;
  summary: string;
  createdAt: string;
  resolve: (approved: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type PendingApprovalView = {
  id: string;
  chatId: string;
  toolName: ToolName;
  args: Record<string, unknown>;
  summary: string;
  createdAt: string;
};

type ApprovalRow = {
  id: string;
  chat_id: string;
  tool_name: string;
  args_json: string;
  summary: string;
  status: string;
  expires_at: string;
  created_at: string;
};

const APPROVAL_TIMEOUT_MS = 5 * 60_000;
const pending = new Map<string, PendingApproval>();
let approvalDb: AppDatabase | null = null;

function persistApprovalInsert(
  id: string,
  chatId: string,
  toolName: ToolName,
  args: Record<string, unknown>,
  summary: string,
  expiresAtIso: string,
): void {
  if (!approvalDb) return;
  try {
    approvalDb
      .prepare(
        `INSERT OR REPLACE INTO pending_approvals (
           id, chat_id, tool_name, args_json, summary, status, expires_at
         ) VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(id, chatId, toolName, JSON.stringify(args), summary, expiresAtIso);
  } catch {
    // onay kaydı yazılamasa bile bellek akışı sürer
  }
}

function persistApprovalStatus(id: string, status: "approved" | "denied" | "expired"): void {
  if (!approvalDb) return;
  try {
    approvalDb
      .prepare(
        `UPDATE pending_approvals
         SET status = ?, resolved_at = datetime('now')
         WHERE id = ? AND status = 'pending'`,
      )
      .run(status, id);
  } catch {
    // yoksay
  }
}

/**
 * Veritabanını onay deposuna bağlar ve önceki oturumdan süresi dolmamış bekleyen onayları geri yükler.
 */
export function initApprovalsStore(db: AppDatabase): PendingApprovalView[] {
  approvalDb = db;
  const nowIso = new Date().toISOString();

  // Süresi dolmuş eski onayları kapat
  db.prepare(
    `UPDATE pending_approvals
     SET status = 'expired', resolved_at = datetime('now')
     WHERE status = 'pending' AND expires_at <= ?`,
  ).run(nowIso);

  const rows = db
    .prepare(
      `SELECT id, chat_id, tool_name, args_json, summary, status, expires_at, created_at
       FROM pending_approvals
       WHERE status = 'pending' AND expires_at > ?
       ORDER BY created_at ASC`,
    )
    .all(nowIso) as ApprovalRow[];

  const restored: PendingApprovalView[] = [];
  for (const row of rows) {
    if (pending.has(row.id)) continue;
    let parsedArgs: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.args_json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        parsedArgs = parsed as Record<string, unknown>;
      }
    } catch {
      parsedArgs = {};
    }
    const remainingMs = Math.max(1_000, new Date(row.expires_at).getTime() - Date.now());
    const finish = (approved: boolean) => {
      const entry = pending.get(row.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(row.id);
      persistApprovalStatus(row.id, approved ? "approved" : "denied");
    };
    const timer = setTimeout(() => {
      const entry = pending.get(row.id);
      if (!entry) return;
      pending.delete(row.id);
      persistApprovalStatus(row.id, "expired");
    }, remainingMs);

    pending.set(row.id, {
      id: row.id,
      chatId: row.chat_id,
      toolName: row.tool_name as ToolName,
      args: parsedArgs,
      summary: row.summary,
      createdAt: row.created_at,
      resolve: finish,
      timer,
    });
    restored.push({
      id: row.id,
      chatId: row.chat_id,
      toolName: row.tool_name as ToolName,
      args: parsedArgs,
      summary: row.summary,
      createdAt: row.created_at,
    });
  }
  return restored;
}

export function clearInMemoryApprovalsForTest(): void {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
  }
  pending.clear();
  approvalDb = null;
}

export function describeApproval(toolName: ToolName, args: Record<string, unknown>): string {
  if (toolName === "write_file") {
    const path = typeof args.path === "string" ? args.path : "(bilinmeyen yol)";
    return `Dosya yaz: ${path}`;
  }
  if (toolName === "run_terminal") {
    const command = typeof args.command === "string" ? args.command : "(boş komut)";
    return `Terminal komutu: ${command}`;
  }
  if (toolName === "open_new_chat") {
    const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : "Yeni sohbet";
    return `Yeni sohbet penceresi aç: "${title}"`;
  }
  if (toolName === "update_agent_instructions") {
    const target =
      typeof args.agentName === "string" && args.agentName.trim()
        ? args.agentName.trim()
        : typeof args.agentId === "string" && args.agentId.trim()
          ? args.agentId.trim()
          : "(bilinmeyen ajan)";
    return `Ajan talimatını düzenle: ${target}`;
  }
  return `Araç çalıştır: ${toolName}`;
}

export function requestApproval(input: {
  id?: string;
  chatId: string;
  toolName: ToolName;
  args: Record<string, unknown>;
  signal: AbortSignal;
}): { id: string; promise: Promise<boolean> } {
  const id = input.id?.trim() || randomUUID();

  const promise = new Promise<boolean>((resolve) => {
    const finish = (approved: boolean, statusOverride?: "expired") => {
      const entry = pending.get(id);
      if (!entry) {
        return;
      }
      clearTimeout(entry.timer);
      pending.delete(id);
      persistApprovalStatus(id, statusOverride ?? (approved ? "approved" : "denied"));
      resolve(approved);
    };

    const timer = setTimeout(() => finish(false, "expired"), APPROVAL_TIMEOUT_MS);

    if (input.signal.aborted) {
      clearTimeout(timer);
      resolve(false);
      return;
    }

    input.signal.addEventListener("abort", () => finish(false), { once: true });

    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + APPROVAL_TIMEOUT_MS).toISOString();
    const summary = describeApproval(input.toolName, input.args);

    persistApprovalInsert(id, input.chatId, input.toolName, input.args, summary, expiresAt);

    pending.set(id, {
      id,
      chatId: input.chatId,
      toolName: input.toolName,
      args: input.args,
      summary,
      createdAt,
      resolve: (approved) => finish(approved),
      timer,
    });
  });

  return { id, promise };
}

export function listPendingApprovals(): PendingApprovalView[] {
  return Array.from(pending.values()).map((item) => ({
    id: item.id,
    chatId: item.chatId,
    toolName: item.toolName,
    args: item.args,
    summary: item.summary,
    createdAt: item.createdAt,
  }));
}

export function resolveApproval(id: string, approved: boolean): boolean {
  const entry = pending.get(id);
  if (!entry) {
    if (approvalDb) {
      const res = approvalDb
        .prepare(
          `UPDATE pending_approvals
           SET status = ?, resolved_at = datetime('now')
           WHERE id = ? AND status = 'pending'`,
        )
        .run(approved ? "approved" : "denied", id);
      return Number(res.changes) > 0;
    }
    return false;
  }
  entry.resolve(approved);
  return true;
}
