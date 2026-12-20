import type { AppDatabase } from "./db.ts";
import { getAdapter, parseCliProviderId } from "./cli-adapters/registry.ts";
import { HttpError, getProviderRecord } from "./providers.ts";

const PROVIDER_KEY = "orchestrator_default_provider_id";
const MODEL_KEY = "orchestrator_default_model";

export type OrchestratorSettings = {
  providerId: string | null;
  model: string | null;
};

function readSetting(db: AppDatabase, key: string): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  const value = row?.value?.trim() ?? "";
  return value ? value : null;
}

function writeSetting(db: AppDatabase, key: string, value: string | null): void {
  if (!value) {
    db.prepare("DELETE FROM settings WHERE key = ?").run(key);
    return;
  }
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
  ).run(key, value);
}

export function getOrchestratorSettings(db: AppDatabase): OrchestratorSettings {
  return {
    providerId: readSetting(db, PROVIDER_KEY),
    model: readSetting(db, MODEL_KEY),
  };
}

export function setOrchestratorSettings(
  db: AppDatabase,
  input: { providerId?: unknown; model?: unknown },
): OrchestratorSettings {
  const providerId =
    typeof input.providerId === "string" && input.providerId.trim() ? input.providerId.trim() : null;
  const model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : null;

  if ((providerId && !model) || (!providerId && model)) {
    throw new HttpError(400, "Varsayılan orkestrasyon modeli için sağlayıcı ve model birlikte seçilmelidir.");
  }

  if (providerId) {
    const cliToolId = parseCliProviderId(providerId);
    if (cliToolId) {
      if (!getAdapter(cliToolId)) {
        throw new HttpError(400, "Seçilen oturumlu araç bulunamadı.");
      }
    } else if (!getProviderRecord(db, providerId)) {
      throw new HttpError(400, "Seçilen sağlayıcı bulunamadı.");
    }
  }

  writeSetting(db, PROVIDER_KEY, providerId);
  writeSetting(db, MODEL_KEY, model);
  return getOrchestratorSettings(db);
}
