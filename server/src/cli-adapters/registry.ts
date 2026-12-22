import type { AppDatabase } from "../db.ts";
import { dispatchHook } from "../hooks/index.ts";
import type {
  CliRunEvent,
  CliRunInput,
  CliToolAdapter,
  CliToolModelRecord,
  CliToolStatus,
} from "./types.ts";
import { antigravityAdapter } from "./antigravity.ts";
import { cursorAdapter } from "./cursor.ts";
import { codexAdapter } from "./codex.ts";
import { claudeAdapter } from "./claude.ts";
import { OPTIONAL_ADAPTERS } from "./optional.ts";

const adapters = new Map<string, CliToolAdapter>();

function wrapAdapterWithHooks(adapter: CliToolAdapter): CliToolAdapter {
  return {
    id: adapter.id,
    name: adapter.name,
    description: adapter.description,
    binary: adapter.binary,
    optional: adapter.optional,
    loginHint: adapter.loginHint,
    checkStatus: () => adapter.checkStatus(),
    listModels: adapter.listModels ? () => adapter.listModels!() : undefined,
    async *run(input: CliRunInput): AsyncGenerator<CliRunEvent> {
      const hookCtx = {
        workspaceDir: input.workspaceDir,
        sessionId: input.sessionId ?? null,
        signal: input.signal,
      };
      const pre = await dispatchHook(
        "beforeCliRun",
        hookCtx,
        {
          cli_tool_id: adapter.id,
          prompt: input.prompt,
          model: input.model ?? null,
          mode: input.mode ?? null,
        },
        adapter.id,
      );
      if (pre.permission === "deny" || pre.permission === "ask") {
        yield {
          type: "error",
          message:
            pre.userMessage ??
            pre.agentMessage ??
            `Hook "${adapter.id}" CLI çalıştırmasını engelledi.`,
        };
        return;
      }

      const effectivePrompt = [
        ...(pre.additionalContexts.length > 0
          ? [`[Hook bağlamı]\n${pre.additionalContexts.join("\n\n")}`]
          : []),
        pre.updatedPrompt ?? input.prompt,
      ].join("\n\n");

      let output = "";
      let exitCode: number | null = null;
      let ok = true;

      try {
        for await (const ev of adapter.run({ ...input, prompt: effectivePrompt })) {
          if (ev.type === "delta") {
            output += ev.text;
          } else if (ev.type === "done") {
            exitCode = ev.exitCode;
            ok = ev.exitCode === 0;
          } else if (ev.type === "error") {
            ok = false;
          }
          yield ev;
        }
      } catch (err) {
        ok = false;
        throw err;
      } finally {
        await dispatchHook(
          "afterCliRun",
          { workspaceDir: input.workspaceDir, sessionId: input.sessionId ?? null },
          {
            cli_tool_id: adapter.id,
            prompt: effectivePrompt,
            output: output.slice(0, 8192),
            exit_code: exitCode,
            ok,
          },
          adapter.id,
        );
      }
    },
  };
}

export function registerAdapter(adapter: CliToolAdapter): void {
  adapters.set(adapter.id, wrapAdapterWithHooks(adapter));
}

registerAdapter(antigravityAdapter);
registerAdapter(cursorAdapter);
registerAdapter(codexAdapter);
registerAdapter(claudeAdapter);
for (const adapter of OPTIONAL_ADAPTERS) {
  registerAdapter(adapter);
}

export function listAdapters(): CliToolAdapter[] {
  return Array.from(adapters.values());
}

export function getAdapter(id: string): CliToolAdapter | null {
  return adapters.get(id) ?? null;
}

export const CLI_PROVIDER_PREFIX = "cli:";

export function toCliProviderId(toolId: string): string {
  return `${CLI_PROVIDER_PREFIX}${toolId}`;
}

export function parseCliProviderId(providerId: string | null | undefined): string | null {
  if (!providerId || !providerId.startsWith(CLI_PROVIDER_PREFIX)) {
    return null;
  }
  const toolId = providerId.slice(CLI_PROVIDER_PREFIX.length).trim();
  return toolId || null;
}

export function listStoredCliToolModels(db: AppDatabase, toolId: string): CliToolModelRecord[] {
  const rows = db
    .prepare(
      `SELECT model, enabled, synced_at
       FROM cli_tool_models
       WHERE tool_id = ?
       ORDER BY rowid ASC`,
    )
    .all(toolId) as Array<{ model: string; enabled: number; synced_at: string }>;
  return rows.map((r) => ({
    model: r.model,
    enabled: r.enabled === 1,
    syncedAt: r.synced_at,
  }));
}

export async function syncCliToolModels(
  db: AppDatabase,
  toolId: string,
): Promise<CliToolModelRecord[]> {
  const adapter = getAdapter(toolId);
  if (!adapter) {
    throw new Error(`Oturumlu araç bulunamadı: ${toolId}`);
  }
  let discovered: string[] = [];
  if (adapter.listModels) {
    discovered = await adapter.listModels().catch(() => []);
  }
  if (discovered.length === 0) {
    const status = await adapter.checkStatus().catch(() => null);
    if (status?.state === "ready") {
      discovered = status.models && status.models.length > 0 ? status.models : ["default"];
    }
  }

  const upsert = db.prepare(
    `INSERT INTO cli_tool_models (tool_id, model, enabled, synced_at)
     VALUES (?, ?, 1, datetime('now'))
     ON CONFLICT(tool_id, model) DO UPDATE SET synced_at = datetime('now')`,
  );
  for (const model of discovered) {
    const clean = model.trim();
    if (clean) {
      upsert.run(toolId, clean);
    }
  }

  return listStoredCliToolModels(db, toolId);
}

export function setCliToolModelEnabled(
  db: AppDatabase,
  toolId: string,
  model: string,
  enabled: boolean,
): CliToolModelRecord[] {
  db.prepare(
    `INSERT INTO cli_tool_models (tool_id, model, enabled, synced_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(tool_id, model) DO UPDATE SET enabled = excluded.enabled`,
  ).run(toolId, model, enabled ? 1 : 0);
  return listStoredCliToolModels(db, toolId);
}

export function setAllCliToolModelsEnabled(
  db: AppDatabase,
  toolId: string,
  enabled: boolean,
): CliToolModelRecord[] {
  db.prepare(`UPDATE cli_tool_models SET enabled = ? WHERE tool_id = ?`).run(
    enabled ? 1 : 0,
    toolId,
  );
  return listStoredCliToolModels(db, toolId);
}

export async function getAllAdapterStatuses(db?: AppDatabase): Promise<CliToolStatus[]> {
  return Promise.all(
    listAdapters().map(async (adapter) => {
      try {
        const status = await adapter.checkStatus();
        let discoveredModels = status.models ?? [];
        if (status.state === "ready" && discoveredModels.length === 0) {
          if (adapter.listModels) {
            const listed = await adapter.listModels().catch(() => []);
            if (listed.length > 0) {
              discoveredModels = listed;
            }
          }
          if (discoveredModels.length === 0) {
            discoveredModels = ["default"];
          }
        }

        if (db && status.state === "ready") {
          let stored = listStoredCliToolModels(db, adapter.id);
          if (stored.length === 0 && discoveredModels.length > 0) {
            const upsert = db.prepare(
              `INSERT INTO cli_tool_models (tool_id, model, enabled, synced_at)
               VALUES (?, ?, 1, datetime('now'))
               ON CONFLICT(tool_id, model) DO UPDATE SET synced_at = datetime('now')`,
            );
            for (const m of discoveredModels) {
              upsert.run(adapter.id, m);
            }
            stored = listStoredCliToolModels(db, adapter.id);
          }
          const enabledModels = stored.filter((item) => item.enabled).map((item) => item.model);
          return {
            ...status,
            models: enabledModels,
            allModels: stored,
          };
        }

        if (db) {
          const stored = listStoredCliToolModels(db, adapter.id);
          return {
            ...status,
            models: discoveredModels,
            allModels: stored,
          };
        }

        return { ...status, models: discoveredModels };
      } catch (error) {
        return {
          id: adapter.id,
          name: adapter.name,
          description: adapter.description,
          binary: adapter.binary,
          optional: adapter.optional,
          state: "missing",
          installed: false,
          authenticated: false,
          detail: error instanceof Error ? error.message : "Durum kontrol edilemedi.",
          loginHint: adapter.loginHint,
          binaryPath: null,
          models: [],
          allModels: db ? listStoredCliToolModels(db, adapter.id) : [],
        };
      }
    }),
  );
}

export async function runCliText(
  toolId: string,
  input: {
    prompt: string;
    workspaceDir: string;
    model?: string | null;
    mode?: "agent" | "plan" | "ask";
    sessionId?: string | null;
    signal: AbortSignal;
    timeoutMs?: number;
    onDelta?: (text: string) => Promise<void> | void;
    onActivity?: (text: string) => Promise<void> | void;
    onRaw?: (stream: "stdout" | "stderr", text: string) => Promise<void> | void;
    onSession?: (sessionId: string) => Promise<void> | void;
  },
): Promise<string> {
  const adapter = getAdapter(toolId);
  if (!adapter) {
    throw new Error(`Oturumlu araç bulunamadı: ${toolId}`);
  }
  let output = "";
  for await (const ev of adapter.run({
    prompt: input.prompt,
    workspaceDir: input.workspaceDir,
    model: input.model && input.model !== "default" ? input.model : null,
    mode: input.mode,
    sessionId: input.sessionId ?? null,
    signal: input.signal,
    timeoutMs: input.timeoutMs,
  })) {
    if (ev.type === "session") {
      if (input.onSession) {
        await input.onSession(ev.sessionId);
      }
    } else if (ev.type === "delta") {
      output += ev.text;
      if (input.onDelta) {
        await input.onDelta(ev.text);
      }
    } else if (ev.type === "activity") {
      if (input.onActivity) {
        await input.onActivity(ev.text);
      }
    } else if (ev.type === "raw") {
      if (input.onRaw) {
        await input.onRaw(ev.stream, ev.text);
      }
    } else if (ev.type === "error") {
      throw new Error(ev.message);
    }
  }
  return output.trim();
}
