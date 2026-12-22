import { randomUUID } from "node:crypto";
import { basename, resolve } from "node:path";
import type { AppDatabase } from "./db.ts";
import { HttpError } from "./providers.ts";

const AUTO_PROJECT_COLORS = [
  "#3b82f6",
  "#8b5cf6",
  "#10b981",
  "#f59e0b",
  "#ec4899",
  "#06b6d4",
];

function normalizeWorkspaceKey(dir: string): string {
  const resolved = resolve(dir.trim());
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

const ALLOWED_PROJECT_ICONS = new Set([
  "",
  "folder",
  "code",
  "globe",
  "server",
  "smartphone",
  "database",
  "cpu",
  "terminal",
  "shield",
  "rocket",
  "layers",
  "book",
]);

function normalizeProjectIcon(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  return ALLOWED_PROJECT_ICONS.has(trimmed) ? trimmed : undefined;
}

export type ProjectView = {
  id: string;
  name: string;
  color: string;
  icon: string;
  workspaceDir: string | null;
  description: string;
  decisionCount: number;
  createdAt: string;
  updatedAt: string;
};

export type ProjectDecisionView = {
  id: string;
  projectId: string;
  sessionId: string | null;
  title: string;
  summary: string;
  createdAt: string;
};

type ProjectRow = {
  id: string;
  name: string;
  color: string;
  icon?: string | null;
  workspace_dir: string | null;
  description: string;
  decision_count?: number;
  created_at: string;
  updated_at: string;
};

type DecisionRow = {
  id: string;
  project_id: string;
  session_id: string | null;
  title: string;
  summary: string;
  created_at: string;
};

function toProject(row: ProjectRow): ProjectView {
  return {
    id: row.id,
    name: row.name,
    color: row.color || "#3b82f6",
    icon: typeof row.icon === "string" ? row.icon : "",
    workspaceDir: row.workspace_dir,
    description: row.description,
    decisionCount: Number(row.decision_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toDecision(row: DecisionRow): ProjectDecisionView {
  return {
    id: row.id,
    projectId: row.project_id,
    sessionId: row.session_id,
    title: row.title,
    summary: row.summary,
    createdAt: row.created_at,
  };
}

export function listProjects(db: AppDatabase): ProjectView[] {
  const rows = db
    .prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM project_decisions d WHERE d.project_id = p.id) AS decision_count
       FROM projects p
       ORDER BY p.updated_at DESC, p.created_at DESC`,
    )
    .all() as ProjectRow[];
  return rows.map(toProject);
}

export function getProject(db: AppDatabase, id: string): ProjectView | null {
  const row = db
    .prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM project_decisions d WHERE d.project_id = p.id) AS decision_count
       FROM projects p
       WHERE p.id = ?`,
    )
    .get(id) as ProjectRow | undefined;
  return row ? toProject(row) : null;
}

export function createProject(
  db: AppDatabase,
  input: {
    name?: unknown;
    color?: unknown;
    icon?: unknown;
    workspaceDir?: unknown;
    description?: unknown;
  },
): ProjectView {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) {
    throw new HttpError(400, "Proje adı boş olamaz.");
  }
  const color =
    typeof input.color === "string" && /^#[0-9a-fA-F]{6}$/.test(input.color.trim())
      ? input.color.trim()
      : "#3b82f6";
  const icon = normalizeProjectIcon(input.icon) ?? "";
  const workspaceDir =
    typeof input.workspaceDir === "string" && input.workspaceDir.trim()
      ? input.workspaceDir.trim()
      : null;
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const id = randomUUID();
  db.prepare(
    `INSERT INTO projects (id, name, color, icon, workspace_dir, description)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, name, color, icon, workspaceDir, description);
  return getProject(db, id)!;
}

export function ensureProjectForWorkspace(
  db: AppDatabase,
  rawWorkspaceDir: string,
): { project: ProjectView; created: boolean } {
  const cleaned = rawWorkspaceDir.trim();
  if (!cleaned) {
    throw new HttpError(400, "Çalışma klasörü boş olamaz.");
  }
  const normalized = resolve(cleaned);
  const needle = normalizeWorkspaceKey(normalized);
  const all = listProjects(db);
  const matched = all.find(
    (p) => p.workspaceDir && normalizeWorkspaceKey(p.workspaceDir) === needle,
  );
  if (matched) {
    return { project: matched, created: false };
  }

  const folderName = basename(normalized) || normalized;
  const color = AUTO_PROJECT_COLORS[all.length % AUTO_PROJECT_COLORS.length];
  const project = createProject(db, {
    name: folderName,
    workspaceDir: normalized,
    color,
  });
  return { project, created: true };
}

function inferWorkspaceDirFromSessionNodes(db: AppDatabase, sessionId: string): string | null {
  const nodes = db
    .prepare(
      `SELECT id, role, json_output, steps_json
       FROM studio_agent_instances
       WHERE session_id = ?`,
    )
    .all(sessionId) as Array<{
    id: string;
    role: string;
    json_output: string;
    steps_json: string;
  }>;

  const ordered = [
    ...nodes.filter((n) => n.role === "Tetikleyici" || n.id.endsWith("_trig")),
    ...nodes.filter((n) => n.role !== "Tetikleyici" && !n.id.endsWith("_trig")),
  ];

  for (const node of ordered) {
    try {
      const jsonOutput = JSON.parse(node.json_output || "{}") as Record<string, unknown>;
      if (typeof jsonOutput.workspaceDir === "string" && jsonOutput.workspaceDir.trim()) {
        return jsonOutput.workspaceDir.trim();
      }
    } catch {
      // ignore malformed node payload
    }
    try {
      const steps = JSON.parse(node.steps_json || "[]") as Array<{ detail?: unknown }>;
      const detail = typeof steps[0]?.detail === "string" ? steps[0].detail.trim() : "";
      if (/^([a-zA-Z]:[\\/]|\/)/.test(detail)) {
        return detail;
      }
    } catch {
      // ignore malformed steps payload
    }
  }
  return null;
}

export function syncSessionWorkspaceProjects(db: AppDatabase): void {
  const rows = db
    .prepare(`SELECT id, project_id, workspace_dir FROM studio_sessions`)
    .all() as Array<{ id: string; project_id: string | null; workspace_dir: string | null }>;

  for (const row of rows) {
    let workspaceDir = row.workspace_dir?.trim() || "";
    if (!workspaceDir) {
      workspaceDir = inferWorkspaceDirFromSessionNodes(db, row.id) ?? "";
      if (workspaceDir) {
        db.prepare("UPDATE studio_sessions SET workspace_dir = ? WHERE id = ?").run(
          workspaceDir,
          row.id,
        );
      }
    }
    if (!workspaceDir) {
      if (row.project_id && !getProject(db, row.project_id)) {
        db.prepare("UPDATE studio_sessions SET project_id = NULL WHERE id = ?").run(row.id);
      }
      continue;
    }

    try {
      const { project } = ensureProjectForWorkspace(db, workspaceDir);
      if (row.project_id !== project.id) {
        db.prepare("UPDATE studio_sessions SET project_id = ? WHERE id = ?").run(project.id, row.id);
      }
    } catch {
      // ignore invalid legacy paths
    }
  }
}

export function updateProject(
  db: AppDatabase,
  id: string,
  input: {
    name?: unknown;
    color?: unknown;
    icon?: unknown;
    workspaceDir?: unknown;
    description?: unknown;
  },
): ProjectView | null {
  const existing = getProject(db, id);
  if (!existing) {
    return null;
  }
  const name =
    typeof input.name === "string" && input.name.trim() ? input.name.trim() : existing.name;
  const color =
    typeof input.color === "string" && /^#[0-9a-fA-F]{6}$/.test(input.color.trim())
      ? input.color.trim()
      : existing.color;
  const icon = normalizeProjectIcon(input.icon) ?? existing.icon;
  const workspaceDir =
    input.workspaceDir === null
      ? null
      : typeof input.workspaceDir === "string"
        ? input.workspaceDir.trim() || null
        : existing.workspaceDir;
  const description =
    typeof input.description === "string" ? input.description.trim() : existing.description;

  db.prepare(
    `UPDATE projects
     SET name = ?, color = ?, icon = ?, workspace_dir = ?, description = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(name, color, icon, workspaceDir, description, id);
  return getProject(db, id);
}

export function deleteProject(db: AppDatabase, id: string): boolean {
  const res = db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  return Number(res.changes) > 0;
}

export function listProjectDecisions(
  db: AppDatabase,
  projectId: string,
  limit = 20,
): ProjectDecisionView[] {
  const rows = db
    .prepare(
      `SELECT * FROM project_decisions
       WHERE project_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(projectId, Math.max(1, Math.min(limit, 100))) as DecisionRow[];
  return rows.map(toDecision);
}

export function addProjectDecision(
  db: AppDatabase,
  projectId: string,
  input: {
    sessionId?: string | null;
    title: string;
    summary: string;
  },
): ProjectDecisionView {
  const project = getProject(db, projectId);
  if (!project) {
    throw new HttpError(404, "Proje bulunamadı.");
  }
  const title = input.title.trim().slice(0, 160) || "Proje Kararı";
  const summary = input.summary.trim().slice(0, 4000);
  if (!summary) {
    throw new HttpError(400, "Karar özeti boş olamaz.");
  }
  const id = randomUUID();
  db.prepare(
    `INSERT INTO project_decisions (id, project_id, session_id, title, summary)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(id, projectId, input.sessionId ?? null, title, summary);
  db.prepare("UPDATE projects SET updated_at = datetime('now') WHERE id = ?").run(projectId);
  const row = db
    .prepare("SELECT * FROM project_decisions WHERE id = ?")
    .get(id) as DecisionRow;
  return toDecision(row);
}

export function deleteProjectDecision(db: AppDatabase, decisionId: string): boolean {
  const res = db.prepare("DELETE FROM project_decisions WHERE id = ?").run(decisionId);
  return Number(res.changes) > 0;
}

export function formatProjectDecisionsContext(
  db: AppDatabase,
  projectId: string | null | undefined,
): string {
  if (!projectId) {
    return "";
  }
  const project = getProject(db, projectId);
  if (!project) {
    return "";
  }
  const decisions = listProjectDecisions(db, projectId, 8);
  const lines: string[] = [
    `[Proje Bağlamı: ${project.name}]`,
    project.description ? `Proje açıklaması: ${project.description}` : "",
  ].filter(Boolean);

  if (decisions.length > 0) {
    lines.push("Bu proje altındaki önceki görev/sohbet kararları (tutarlılık için dikkate al):");
    for (const d of decisions) {
      lines.push(`- (${d.createdAt}) ${d.title}: ${d.summary.slice(0, 600)}`);
    }
  }
  return lines.join("\n");
}
