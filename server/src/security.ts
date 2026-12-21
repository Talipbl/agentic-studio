import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";

export type SandboxMode = "workspace" | "strict" | "off";

export type CommandAuditLog = {
  id: string;
  toolName: string;
  command: string;
  workspaceDir: string;
  sandboxMode: SandboxMode;
  status: "ok" | "error" | "blocked" | "denied";
  approved: boolean;
  durationMs: number;
  outputPreview: string;
  createdAt: string;
};

type AuditRow = {
  id: string;
  tool_name: string;
  command: string;
  workspace_dir: string;
  sandbox_mode: SandboxMode;
  status: "ok" | "error" | "blocked" | "denied";
  approved: number;
  duration_ms: number;
  output_preview: string;
  created_at: string;
};

const MAX_AUDIT_LOGS = 300;

const DANGEROUS_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\brm\s+-rf\s+[/\\]/i, reason: "Kök dizinde özyinelemeli silme engellendi." },
  { re: /\bdel\s+\/[sfq].*[a-z]:\\/i, reason: "Sistem sürücüsünde toplu silme engellendi." },
  { re: /\bformat\s+[a-z]:/i, reason: "Disk biçimlendirme komutu engellendi." },
  { re: /\b(shutdown|restart-computer|stop-computer|diskpart)\b/i, reason: "Sistem kontrol komutu engellendi." },
  { re: /\breg\s+(delete|add)\b/i, reason: "Kayıt defteri değişikliği engellendi." },
  { re: /\bset-executionpolicy\b/i, reason: "PowerShell yürütme politikası değişikliği engellendi." },
  { re: /\bremove-item\b[^\n]*-recurse[^\n]*([a-z]:\\|\.\.)/i, reason: "Çalışma klasörü dışında özyinelemeli silme engellendi." },
];

const STRICT_ALLOWED_PREFIXES = [
  "git",
  "npm",
  "npx",
  "node",
  "pnpm",
  "yarn",
  "python",
  "py",
  "dir",
  "ls",
  "cat",
  "type",
  "rg",
  "findstr",
  "echo",
  "pwd",
  "get-childitem",
  "get-content",
  "where",
];

export function getSandboxMode(db: AppDatabase): SandboxMode {
  const row = db
    .prepare("SELECT value FROM settings WHERE key = 'sandbox_mode'")
    .get() as { value: string } | undefined;
  if (row?.value === "strict" || row?.value === "off" || row?.value === "workspace") {
    return row.value;
  }
  return "workspace";
}

export function setSandboxMode(db: AppDatabase, mode: SandboxMode): SandboxMode {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES ('sandbox_mode', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
  ).run(mode);
  return mode;
}

export function checkCommandSandbox(
  command: string,
  mode: SandboxMode,
): { allowed: boolean; reason?: string } {
  if (mode === "off") {
    return { allowed: true };
  }

  const trimmed = command.trim();
  for (const rule of DANGEROUS_PATTERNS) {
    if (rule.re.test(trimmed)) {
      return { allowed: false, reason: `Sandbox engeli: ${rule.reason}` };
    }
  }

  if (mode === "strict") {
    const firstToken = trimmed.split(/\s+/)[0]?.toLowerCase() ?? "";
    if (!STRICT_ALLOWED_PREFIXES.includes(firstToken)) {
      return {
        allowed: false,
        reason: `Sıkı sandbox engeli: "${firstToken}" komutu izin listesinde değil.`,
      };
    }
  }

  return { allowed: true };
}

export function recordCommandLog(
  db: AppDatabase,
  entry: {
    toolName: string;
    command: string;
    workspaceDir: string;
    sandboxMode: SandboxMode;
    status: "ok" | "error" | "blocked" | "denied";
    approved: boolean;
    durationMs: number;
    outputPreview: string;
  },
): CommandAuditLog {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO command_audit_logs
     (id, tool_name, command, workspace_dir, sandbox_mode, status, approved, duration_ms, output_preview)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    entry.toolName,
    entry.command.slice(0, 1000),
    entry.workspaceDir,
    entry.sandboxMode,
    entry.status,
    entry.approved ? 1 : 0,
    Math.max(0, Math.round(entry.durationMs)),
    entry.outputPreview.slice(0, 600),
  );

  db.prepare(
    `DELETE FROM command_audit_logs
     WHERE id NOT IN (
       SELECT id FROM command_audit_logs ORDER BY created_at DESC, rowid DESC LIMIT ?
     )`,
  ).run(MAX_AUDIT_LOGS);

  const row = db
    .prepare(
      `SELECT id, tool_name, command, workspace_dir, sandbox_mode, status, approved, duration_ms, output_preview, created_at
       FROM command_audit_logs WHERE id = ?`,
    )
    .get(id) as AuditRow;
  return toAuditLog(row);
}

function toAuditLog(row: AuditRow): CommandAuditLog {
  return {
    id: row.id,
    toolName: row.tool_name,
    command: row.command,
    workspaceDir: row.workspace_dir,
    sandboxMode: row.sandbox_mode,
    status: row.status,
    approved: row.approved === 1,
    durationMs: row.duration_ms,
    outputPreview: row.output_preview,
    createdAt: row.created_at,
  };
}

export function listCommandLogs(db: AppDatabase, limit = 80): CommandAuditLog[] {
  const safeLimit = Math.min(Math.max(limit, 1), 300);
  const rows = db
    .prepare(
      `SELECT id, tool_name, command, workspace_dir, sandbox_mode, status, approved, duration_ms, output_preview, created_at
       FROM command_audit_logs
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`,
    )
    .all(safeLimit) as AuditRow[];
  return rows.map(toAuditLog);
}

export function clearCommandLogs(db: AppDatabase): number {
  const res = db.prepare("DELETE FROM command_audit_logs").run();
  return Number(res.changes);
}
