import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type AppDatabase = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  base_url TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  system_prompt TEXT NOT NULL DEFAULT '',
  provider_id TEXT,
  model TEXT,
  tools_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  agent_id TEXT,
  provider_id TEXT,
  model TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (agent_id) REFERENCES agents(id)
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  model TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (chat_id) REFERENCES chats(id)
);

CREATE TABLE IF NOT EXISTS message_attachments (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  message_id TEXT,
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (chat_id) REFERENCES chats(id)
);
CREATE INDEX IF NOT EXISTS idx_message_attachments_message ON message_attachments(message_id);

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'sequential',
  steps_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT,
  workflow_name TEXT NOT NULL,
  mode TEXT NOT NULL,
  input TEXT NOT NULL,
  workspace_dir TEXT NOT NULL,
  status TEXT NOT NULL,
  final_output TEXT NOT NULL DEFAULT '',
  error TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS workflow_run_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  step_name TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_label TEXT NOT NULL,
  prompt TEXT NOT NULL DEFAULT '',
  output TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  error TEXT,
  started_at TEXT,
  finished_at TEXT,
  FOREIGN KEY (run_id) REFERENCES workflow_runs(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS capability_profiles (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL,
  domain TEXT NOT NULL,
  score REAL NOT NULL DEFAULT 0.6,
  success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  avg_latency_ms INTEGER NOT NULL DEFAULT 0,
  user_thumbs_up INTEGER NOT NULL DEFAULT 0,
  user_thumbs_down INTEGER NOT NULL DEFAULT 0,
  override_count INTEGER NOT NULL DEFAULT 0,
  manager_notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(target_type, target_id, model, domain)
);

CREATE TABLE IF NOT EXISTS task_evaluations (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  domain TEXT NOT NULL,
  task_summary TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  target_label TEXT NOT NULL,
  success INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  user_rating INTEGER,
  was_overridden INTEGER NOT NULL DEFAULT 0,
  manager_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orchestrator_presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  preferred_channel TEXT NOT NULL DEFAULT 'auto',
  preferred_cli_tool_id TEXT,
  preferred_agent_id TEXT,
  preferred_provider_id TEXT,
  preferred_model TEXT,
  allowed_channels_json TEXT NOT NULL DEFAULT '["cli","agent","model"]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cli_tool_models (
  tool_id TEXT NOT NULL,
  model TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  synced_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tool_id, model)
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#3b82f6',
  icon TEXT NOT NULL DEFAULT '',
  workspace_dir TEXT,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS project_decisions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  session_id TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS rag_indexes (
  id TEXT PRIMARY KEY,
  root_path TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'idle',
  file_count INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  embedding_mode TEXT NOT NULL DEFAULT 'local',
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS rag_chunks (
  id TEXT PRIMARY KEY,
  index_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  content TEXT NOT NULL,
  embedding_json TEXT,
  FOREIGN KEY (index_id) REFERENCES rag_indexes(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS rag_chunks_index_id ON rag_chunks(index_id);

CREATE VIRTUAL TABLE IF NOT EXISTS rag_chunks_fts USING fts5(
  chunk_id UNINDEXED,
  index_id UNINDEXED,
  rel_path,
  content,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS memory_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  source_id TEXT,
  project_id TEXT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  embedding_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS memory_items_project_id ON memory_items(project_id);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_items_fts USING fts5(
  item_id UNINDEXED,
  project_id UNINDEXED,
  title,
  content,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS assistant_notes (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE VIRTUAL TABLE IF NOT EXISTS assistant_notes_fts USING fts5(
  note_id UNINDEXED,
  title,
  content,
  tags,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS assistant_todos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  priority TEXT NOT NULL DEFAULT 'normal',
  due_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS assistant_recurring_tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  schedule TEXT NOT NULL DEFAULT 'daily',
  time_of_day TEXT NOT NULL DEFAULT '09:00',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  next_run_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS assistant_calendar_sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  source_uri TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_synced_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS assistant_calendar_events (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  external_uid TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  start_at TEXT NOT NULL,
  end_at TEXT,
  all_day INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (source_id) REFERENCES assistant_calendar_sources(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS assistant_calendar_events_start_at ON assistant_calendar_events(start_at);

CREATE TABLE IF NOT EXISTS app_notifications (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  source_type TEXT,
  source_id TEXT,
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS command_audit_logs (
  id TEXT PRIMARY KEY,
  tool_name TEXT NOT NULL,
  command TEXT NOT NULL,
  workspace_dir TEXT NOT NULL,
  sandbox_mode TEXT NOT NULL DEFAULT 'workspace',
  status TEXT NOT NULL,
  approved INTEGER NOT NULL DEFAULT 1,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  output_preview TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS studio_sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'idle',
  updated_label TEXT NOT NULL DEFAULT '',
  project_id TEXT,
  workspace_dir TEXT,
  preset_id TEXT NOT NULL DEFAULT 'builtin-preset-auto',
  orchestrator_model_key TEXT NOT NULL DEFAULT 'auto',
  selected_node_id TEXT,
  open_tabs_json TEXT NOT NULL DEFAULT '[]',
  plan_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS studio_agent_instances (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  parent_instance_id TEXT,
  step_index INTEGER,
  agent_id TEXT,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '',
  target_type TEXT,
  target_id TEXT,
  provider_id TEXT,
  external_session_id TEXT,
  turn_count INTEGER NOT NULL DEFAULT 1,
  color TEXT NOT NULL DEFAULT '#6366f1',
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'idle',
  duration TEXT NOT NULL DEFAULT '—',
  system_prompt TEXT NOT NULL DEFAULT '',
  messages_json TEXT NOT NULL DEFAULT '[]',
  steps_json TEXT NOT NULL DEFAULT '[]',
  json_output TEXT NOT NULL DEFAULT '{}',
  evaluation_json TEXT,
  last_activity_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (session_id) REFERENCES studio_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS studio_agent_instances_session ON studio_agent_instances(session_id, sort_order);

CREATE TABLE IF NOT EXISTS studio_agent_edges (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  from_node_id TEXT NOT NULL,
  to_node_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (session_id) REFERENCES studio_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS studio_agent_edges_session ON studio_agent_edges(session_id, sort_order);

CREATE TABLE IF NOT EXISTS studio_session_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  sender TEXT NOT NULL,
  role TEXT NOT NULL,
  time_label TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  sources_json TEXT,
  FOREIGN KEY (session_id) REFERENCES studio_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS studio_session_messages_session ON studio_session_messages(session_id, sort_order);

CREATE TABLE IF NOT EXISTS lg_checkpoints (
  thread_id TEXT NOT NULL,
  checkpoint_ns TEXT NOT NULL DEFAULT '',
  checkpoint_id TEXT NOT NULL,
  parent_checkpoint_id TEXT,
  type TEXT NOT NULL,
  checkpoint BLOB NOT NULL,
  metadata_type TEXT NOT NULL,
  metadata BLOB NOT NULL,
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
);

CREATE INDEX IF NOT EXISTS lg_checkpoints_thread_ns ON lg_checkpoints(thread_id, checkpoint_ns, checkpoint_id DESC);

CREATE TABLE IF NOT EXISTS lg_checkpoint_writes (
  thread_id TEXT NOT NULL,
  checkpoint_ns TEXT NOT NULL DEFAULT '',
  checkpoint_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  channel TEXT NOT NULL,
  type TEXT NOT NULL,
  value BLOB NOT NULL,
  task_path TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
);

CREATE INDEX IF NOT EXISTS lg_checkpoint_writes_lookup ON lg_checkpoint_writes(thread_id, checkpoint_ns, checkpoint_id);

CREATE TABLE IF NOT EXISTS lg_orchestration_runs (
  run_id TEXT PRIMARY KEY,
  studio_session_id TEXT,
  plan_json TEXT NOT NULL,
  workspace_dir TEXT NOT NULL,
  project_id TEXT,
  rag_enabled INTEGER,
  rag_index_id TEXT,
  prior_steps_json TEXT,
  existing_agents_json TEXT,
  intervention_note TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  pending_approval_id TEXT,
  pending_approval_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS lg_orchestration_runs_status ON lg_orchestration_runs(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS lg_orchestration_runs_approval ON lg_orchestration_runs(pending_approval_id);

CREATE TABLE IF NOT EXISTS run_spans (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  parent_span_id TEXT,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok',
  provider TEXT,
  model TEXT,
  tokens_in INTEGER,
  tokens_out INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS run_spans_run_created ON run_spans(run_id, created_at ASC);
CREATE INDEX IF NOT EXISTS run_spans_kind_created ON run_spans(kind, created_at DESC);

CREATE TABLE IF NOT EXISTS orchestration_runs (
  run_id TEXT PRIMARY KEY,
  session_id TEXT,
  task TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running',
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  error_summary TEXT
);

CREATE INDEX IF NOT EXISTS orchestration_runs_started ON orchestration_runs(started_at DESC);

CREATE TABLE IF NOT EXISTS pending_approvals (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  args_json TEXT NOT NULL DEFAULT '{}',
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS pending_approvals_status_exp ON pending_approvals(status, expires_at);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued',
  priority INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  run_after TEXT NOT NULL DEFAULT (datetime('now')),
  locked_at TEXT,
  started_at TEXT,
  finished_at TEXT,
  result_json TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_jobs_claim ON jobs(status, run_after, priority DESC, created_at);

CREATE TABLE IF NOT EXISTS role_inbox_items (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  priority TEXT NOT NULL DEFAULT 'normal',
  source_type TEXT NOT NULL DEFAULT 'manual',
  source_id TEXT,
  workflow_id TEXT,
  job_id TEXT,
  output TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_role_inbox_agent ON role_inbox_items(agent_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS pending_questions (
  id TEXT PRIMARY KEY,
  chat_id TEXT,
  run_id TEXT,
  agent_id TEXT,
  agent_name TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  allow_free_text INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  answer_option_id TEXT,
  answer_text TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_pending_questions_status ON pending_questions(status, chat_id, created_at);
`;

export function resolveDatabasePath(): string {
  if (process.env.MAR_DB_PATH) {
    return process.env.MAR_DB_PATH;
  }

  const appData = process.env.APPDATA ?? join(process.cwd(), ".data");
  return join(appData, "AgenticStudio", "app.db");
}

function migrateDropProviderForeignKeys(db: AppDatabase): void {
  const agentFks = db.prepare("PRAGMA foreign_key_list(agents)").all() as Array<{
    table: string;
  }>;
  if (agentFks.some((fk) => fk.table === "providers")) {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(`
      BEGIN TRANSACTION;
      CREATE TABLE agents_new (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        system_prompt TEXT NOT NULL DEFAULT '',
        provider_id TEXT,
        model TEXT,
        tools_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO agents_new (id, name, role, system_prompt, provider_id, model, tools_json, created_at)
      SELECT id, name, role, system_prompt, provider_id, model, tools_json, created_at FROM agents;
      DROP TABLE agents;
      ALTER TABLE agents_new RENAME TO agents;
      COMMIT;
    `);
    db.exec("PRAGMA foreign_keys = ON;");
  }

  const chatFks = db.prepare("PRAGMA foreign_key_list(chats)").all() as Array<{
    table: string;
  }>;
  if (chatFks.some((fk) => fk.table === "providers")) {
    db.exec("PRAGMA foreign_keys = OFF;");
    db.exec(`
      BEGIN TRANSACTION;
      CREATE TABLE chats_new (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        agent_id TEXT,
        provider_id TEXT,
        model TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (agent_id) REFERENCES agents(id)
      );
      INSERT INTO chats_new (id, title, agent_id, provider_id, model, created_at, updated_at)
      SELECT id, title, agent_id, provider_id, model, created_at, updated_at FROM chats;
      DROP TABLE chats;
      ALTER TABLE chats_new RENAME TO chats;
      COMMIT;
    `);
    db.exec("PRAGMA foreign_keys = ON;");
  }
}

function migrateStudioSessionWorkspaceDir(db: AppDatabase): void {
  const cols = db.prepare("PRAGMA table_info(studio_sessions)").all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "workspace_dir")) {
    db.exec("ALTER TABLE studio_sessions ADD COLUMN workspace_dir TEXT;");
  }
}

function migrateRecurringTaskTargets(db: AppDatabase): void {
  const cols = db.prepare("PRAGMA table_info(assistant_recurring_tasks)").all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "target_type")) {
    db.exec("ALTER TABLE assistant_recurring_tasks ADD COLUMN target_type TEXT NOT NULL DEFAULT 'notification';");
  }
  if (!cols.some((c) => c.name === "target_agent_id")) {
    db.exec("ALTER TABLE assistant_recurring_tasks ADD COLUMN target_agent_id TEXT;");
  }
  if (!cols.some((c) => c.name === "target_workflow_id")) {
    db.exec("ALTER TABLE assistant_recurring_tasks ADD COLUMN target_workflow_id TEXT;");
  }
}

function migrateProjectIcon(db: AppDatabase): void {
  const cols = db.prepare("PRAGMA table_info(projects)").all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "icon")) {
    db.exec("ALTER TABLE projects ADD COLUMN icon TEXT NOT NULL DEFAULT '';");
  }
}

export function openDatabase(dbPath = resolveDatabasePath()): AppDatabase {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  migrateDropProviderForeignKeys(db);
  migrateStudioSessionWorkspaceDir(db);
  migrateRecurringTaskTargets(db);
  migrateProjectIcon(db);
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
  ).run("schema_version", "17");
  return db;
}

export function listTables(db: AppDatabase): string[] {
  const rows = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
       ORDER BY name`,
    )
    .all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}
