import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { ensureProjectForWorkspace, getProject } from "./projects.ts";

export type StudioNodeSnapshot = {
  id: string;
  stepIndex?: number;
  agentId?: string;
  parentInstanceId?: string | null;
  name: string;
  role: string;
  model: string;
  targetType?: string | null;
  targetId?: string | null;
  providerId?: string | null;
  externalSessionId?: string | null;
  turnCount?: number;
  color: string;
  x: number;
  y: number;
  status: string;
  duration: string;
  systemPrompt: string;
  messages: Array<Record<string, unknown>>;
  steps: Array<Record<string, unknown>>;
  jsonOutput: Record<string, unknown>;
  evaluation?: Record<string, unknown> | null;
};

export type StudioEdgeSnapshot = {
  from: string;
  to: string;
};

export type StudioChatMessageSnapshot = {
  sender: string;
  role: "user" | "agent";
  time: string;
  text: string;
  sources?: Array<Record<string, unknown>>;
};

export type StudioSessionSnapshot = {
  id: string;
  title: string;
  subtitle: string;
  status: string;
  updatedAt: string;
  projectId?: string | null;
  workspaceDir?: string | null;
  presetId: string;
  orchestratorModelKey: string;
  plan: Record<string, unknown> | null;
  selectedNodeId: string | null;
  openTabs: string[];
  chatMessages: StudioChatMessageSnapshot[];
  nodes: StudioNodeSnapshot[];
  edges: StudioEdgeSnapshot[];
};

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function listStudioSessions(db: AppDatabase): StudioSessionSnapshot[] {
  const sessions = db
    .prepare(
      `SELECT id, title, subtitle, status, updated_label, project_id, workspace_dir, preset_id,
              orchestrator_model_key, selected_node_id, open_tabs_json, plan_json
       FROM studio_sessions
       ORDER BY updated_at DESC, rowid DESC`,
    )
    .all() as Array<{
    id: string;
    title: string;
    subtitle: string;
    status: string;
    updated_label: string;
    project_id: string | null;
    workspace_dir: string | null;
    preset_id: string;
    orchestrator_model_key: string;
    selected_node_id: string | null;
    open_tabs_json: string;
    plan_json: string | null;
  }>;

  const nodesStmt = db.prepare(
    `SELECT id, step_index, agent_id, parent_instance_id, name, role, model,
            target_type, target_id, provider_id, external_session_id, turn_count,
            color, x, y, status, duration, system_prompt, messages_json, steps_json,
            json_output, evaluation_json
     FROM studio_agent_instances
     WHERE session_id = ?
     ORDER BY sort_order ASC`,
  );
  const edgesStmt = db.prepare(
    `SELECT from_node_id, to_node_id
     FROM studio_agent_edges
     WHERE session_id = ?
     ORDER BY sort_order ASC`,
  );
  const chatStmt = db.prepare(
    `SELECT sender, role, time_label, text, sources_json
     FROM studio_session_messages
     WHERE session_id = ?
     ORDER BY sort_order ASC`,
  );

  return sessions.map((s) => {
    const nodeRows = nodesStmt.all(s.id) as Array<{
      id: string;
      step_index: number | null;
      agent_id: string | null;
      parent_instance_id: string | null;
      name: string;
      role: string;
      model: string;
      target_type: string | null;
      target_id: string | null;
      provider_id: string | null;
      external_session_id: string | null;
      turn_count: number;
      color: string;
      x: number;
      y: number;
      status: string;
      duration: string;
      system_prompt: string;
      messages_json: string;
      steps_json: string;
      json_output: string;
      evaluation_json: string | null;
    }>;
    const edgeRows = edgesStmt.all(s.id) as Array<{
      from_node_id: string;
      to_node_id: string;
    }>;
    const chatRows = chatStmt.all(s.id) as Array<{
      sender: string;
      role: string;
      time_label: string;
      text: string;
      sources_json: string | null;
    }>;

    return {
      id: s.id,
      title: s.title,
      subtitle: s.subtitle,
      status: s.status === "running" ? "idle" : s.status,
      updatedAt: s.updated_label,
      projectId: s.project_id,
      workspaceDir: s.workspace_dir ?? null,
      presetId: s.preset_id || "builtin-preset-auto",
      orchestratorModelKey: s.orchestrator_model_key || "auto",
      plan: safeJsonParse<Record<string, unknown> | null>(s.plan_json, null),
      selectedNodeId: s.selected_node_id,
      openTabs: safeJsonParse<string[]>(s.open_tabs_json, []),
      nodes: nodeRows.map((n) => ({
        id: n.id,
        stepIndex: n.step_index ?? undefined,
        agentId: n.agent_id ?? undefined,
        parentInstanceId: n.parent_instance_id ?? null,
        name: n.name,
        role: n.role,
        model: n.model,
        targetType: n.target_type ?? null,
        targetId: n.target_id ?? null,
        providerId: n.provider_id ?? null,
        externalSessionId: n.external_session_id ?? null,
        turnCount: n.turn_count || 1,
        color: n.color,
        x: n.x,
        y: n.y,
        status: n.status === "running" || n.status === "waiting" ? "idle" : n.status,
        duration: n.duration,
        systemPrompt: n.system_prompt,
        messages: safeJsonParse<Array<Record<string, unknown>>>(n.messages_json, []),
        steps: safeJsonParse<Array<Record<string, unknown>>>(n.steps_json, []),
        jsonOutput: safeJsonParse<Record<string, unknown>>(n.json_output, {}),
        evaluation: safeJsonParse<Record<string, unknown> | null>(n.evaluation_json, null),
      })),
      edges: edgeRows.map((e) => ({ from: e.from_node_id, to: e.to_node_id })),
      chatMessages: chatRows.map((m) => ({
        sender: m.sender,
        role: m.role === "user" ? "user" : "agent",
        time: m.time_label,
        text: m.text,
        sources: safeJsonParse<Array<Record<string, unknown>> | undefined>(m.sources_json, undefined),
      })),
    };
  });
}

export function getStudioSession(db: AppDatabase, id: string): StudioSessionSnapshot | null {
  return listStudioSessions(db).find((item) => item.id === id) ?? null;
}

export function upsertStudioSessionSnapshot(
  db: AppDatabase,
  snapshot: StudioSessionSnapshot,
): void {
  const sessionId = snapshot.id.trim();
  if (!sessionId) return;

  const inferredFromNodes = (() => {
    for (const node of snapshot.nodes ?? []) {
      const joDir =
        node.jsonOutput && typeof node.jsonOutput.workspaceDir === "string"
          ? node.jsonOutput.workspaceDir.trim()
          : "";
      if (joDir) return joDir;
      const detail =
        typeof node.steps?.[0]?.detail === "string" ? String(node.steps[0].detail).trim() : "";
      if (/^([a-zA-Z]:[\\/]|\/)/.test(detail)) return detail;
    }
    return null;
  })();
  const cleanedWorkspaceDir = snapshot.workspaceDir?.trim() || inferredFromNodes;
  let resolvedProjectId = snapshot.projectId ?? null;
  if (resolvedProjectId && !getProject(db, resolvedProjectId)) {
    resolvedProjectId = null;
  }
  if (cleanedWorkspaceDir) {
    try {
      resolvedProjectId = ensureProjectForWorkspace(db, cleanedWorkspaceDir).project.id;
    } catch {
      // ignore invalid workspace path
    }
  }

  db.exec("BEGIN TRANSACTION");
  try {
    db.prepare(
      `INSERT INTO studio_sessions (
        id, title, subtitle, status, updated_label, project_id, workspace_dir, preset_id,
        orchestrator_model_key, selected_node_id, open_tabs_json, plan_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        subtitle = excluded.subtitle,
        status = excluded.status,
        updated_label = excluded.updated_label,
        project_id = excluded.project_id,
        workspace_dir = excluded.workspace_dir,
        preset_id = excluded.preset_id,
        orchestrator_model_key = excluded.orchestrator_model_key,
        selected_node_id = excluded.selected_node_id,
        open_tabs_json = excluded.open_tabs_json,
        plan_json = excluded.plan_json,
        updated_at = datetime('now')`,
    ).run(
      sessionId,
      snapshot.title || "Görev Oturumu",
      snapshot.subtitle || "",
      snapshot.status || "idle",
      snapshot.updatedAt || "",
      resolvedProjectId,
      cleanedWorkspaceDir,
      snapshot.presetId || "builtin-preset-auto",
      snapshot.orchestratorModelKey || "auto",
      snapshot.selectedNodeId ?? null,
      JSON.stringify(Array.isArray(snapshot.openTabs) ? snapshot.openTabs : []),
      snapshot.plan ? JSON.stringify(snapshot.plan) : null,
    );

    db.prepare("DELETE FROM studio_agent_instances WHERE session_id = ?").run(sessionId);
    const insertNode = db.prepare(
      `INSERT INTO studio_agent_instances (
        id, session_id, sort_order, parent_instance_id, step_index, agent_id, name, role, model,
        target_type, target_id, provider_id, external_session_id, turn_count,
        color, x, y, status, duration, system_prompt, messages_json, steps_json,
        json_output, evaluation_json, last_activity_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    );

    const nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const jo = (n.jsonOutput ?? {}) as Record<string, unknown>;
      const targetType =
        n.targetType ?? (typeof jo.targetType === "string" ? jo.targetType : null);
      const targetId = n.targetId ?? (typeof jo.targetId === "string" ? jo.targetId : null);
      const providerId =
        n.providerId ?? (typeof jo.providerId === "string" ? jo.providerId : null);
      const externalSessionId =
        n.externalSessionId ??
        (typeof jo.externalSessionId === "string" ? jo.externalSessionId : null);

      insertNode.run(
        n.id,
        sessionId,
        i,
        n.parentInstanceId ?? null,
        typeof n.stepIndex === "number" ? n.stepIndex : null,
        n.agentId ?? null,
        n.name || "Ajan",
        n.role || "Uzman Ajan",
        n.model || "",
        targetType,
        targetId,
        providerId,
        externalSessionId,
        typeof n.turnCount === "number" && n.turnCount > 0 ? n.turnCount : 1,
        n.color || "#6366f1",
        Number.isFinite(n.x) ? n.x : 0,
        Number.isFinite(n.y) ? n.y : 0,
        n.status || "idle",
        n.duration || "—",
        n.systemPrompt || "",
        JSON.stringify(Array.isArray(n.messages) ? n.messages : []),
        JSON.stringify(Array.isArray(n.steps) ? n.steps : []),
        JSON.stringify(jo),
        n.evaluation ? JSON.stringify(n.evaluation) : null,
      );
    }

    db.prepare("DELETE FROM studio_agent_edges WHERE session_id = ?").run(sessionId);
    const insertEdge = db.prepare(
      `INSERT INTO studio_agent_edges (id, session_id, from_node_id, to_node_id, sort_order)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const edges = Array.isArray(snapshot.edges) ? snapshot.edges : [];
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!e?.from || !e?.to) continue;
      insertEdge.run(randomUUID(), sessionId, e.from, e.to, i);
    }

    db.prepare("DELETE FROM studio_session_messages WHERE session_id = ?").run(sessionId);
    const insertMsg = db.prepare(
      `INSERT INTO studio_session_messages (
        id, session_id, sort_order, sender, role, time_label, text, sources_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const msgs = Array.isArray(snapshot.chatMessages) ? snapshot.chatMessages : [];
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      insertMsg.run(
        randomUUID(),
        sessionId,
        i,
        m.sender || "Sistem",
        m.role === "user" ? "user" : "agent",
        m.time || "",
        m.text || "",
        m.sources ? JSON.stringify(m.sources) : null,
      );
    }

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function updateAgentInstanceExternalSession(
  db: AppDatabase,
  instanceId: string,
  externalSessionId: string,
): void {
  if (!instanceId || !externalSessionId) return;
  db.prepare(
    `UPDATE studio_agent_instances
     SET external_session_id = ?, last_activity_at = datetime('now')
     WHERE id = ?`,
  ).run(externalSessionId, instanceId);
}

export function deleteStudioSession(db: AppDatabase, id: string): boolean {
  const res = db.prepare("DELETE FROM studio_sessions WHERE id = ?").run(id);
  return Number(res.changes ?? 0) > 0;
}
