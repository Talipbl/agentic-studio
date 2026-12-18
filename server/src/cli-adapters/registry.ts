import type { CliToolAdapter, CliToolStatus } from "./types.ts";
import { antigravityAdapter } from "./antigravity.ts";
import { cursorAdapter } from "./cursor.ts";
import { codexAdapter } from "./codex.ts";
import { claudeAdapter } from "./claude.ts";
import { OPTIONAL_ADAPTERS } from "./optional.ts";

const adapters = new Map<string, CliToolAdapter>();

export function registerAdapter(adapter: CliToolAdapter): void {
  adapters.set(adapter.id, adapter);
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

export async function getAllAdapterStatuses(): Promise<CliToolStatus[]> {
  return Promise.all(
    listAdapters().map(async (adapter) => {
      try {
        return await adapter.checkStatus();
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
        };
      }
    }),
  );
}
