import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import {
  deleteSecret,
  getSecret,
  providerSecretAccount,
  setSecret,
} from "./secrets.ts";

export const PROVIDER_KINDS = ["ollama", "openai-compatible"] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export const DEFAULT_BASE_URLS: Record<ProviderKind, string> = {
  ollama: process.env.MAR_OLLAMA_URL?.trim() || "http://127.0.0.1:11434",
  "openai-compatible": "https://api.openai.com/v1",
};

export type ProviderView = {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  hasKey: boolean;
  enabled: boolean;
};

export type ProviderRecord = ProviderView & { apiKey: string | null };

type ProviderRow = {
  id: string;
  name: string;
  kind: string;
  base_url: string | null;
  enabled: number;
};

const REQUEST_TIMEOUT_MS = 8000;

function isProviderKind(value: unknown): value is ProviderKind {
  return typeof value === "string" && (PROVIDER_KINDS as readonly string[]).includes(value);
}

function toView(row: ProviderRow): ProviderView {
  const kind = row.kind as ProviderKind;
  return {
    id: row.id,
    name: row.name,
    kind,
    baseUrl: row.base_url ?? DEFAULT_BASE_URLS[kind],
    hasKey: getSecret(providerSecretAccount(row.id)) !== null,
    enabled: row.enabled === 1,
  };
}

export function listProviders(db: AppDatabase): ProviderView[] {
  const rows = db
    .prepare("SELECT id, name, kind, base_url, enabled FROM providers ORDER BY created_at, name")
    .all() as ProviderRow[];
  return rows.map(toView);
}

export function getProviderRecord(db: AppDatabase, id: string): ProviderRecord | null {
  const row = db
    .prepare("SELECT id, name, kind, base_url, enabled FROM providers WHERE id = ?")
    .get(id) as ProviderRow | undefined;
  if (!row) {
    return null;
  }
  const view = toView(row);
  return { ...view, apiKey: getSecret(providerSecretAccount(id)) };
}

export type CreateProviderInput = {
  name: string;
  kind: unknown;
  baseUrl?: unknown;
  apiKey?: unknown;
};

export function createProvider(db: AppDatabase, input: CreateProviderInput): ProviderView {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) {
    throw new HttpError(400, "Sağlayıcı adı boş olamaz.");
  }
  if (!isProviderKind(input.kind)) {
    throw new HttpError(400, "Geçersiz sağlayıcı türü.");
  }

  const rawBase = typeof input.baseUrl === "string" && input.baseUrl.trim()
    ? input.baseUrl.trim()
    : DEFAULT_BASE_URLS[input.kind];
  let baseUrl: string;
  try {
    baseUrl = new URL(rawBase).toString().replace(/\/$/, "");
  } catch {
    throw new HttpError(400, "Geçersiz temel adres (URL).");
  }

  const id = randomUUID();
  db.prepare("INSERT INTO providers (id, name, kind, base_url) VALUES (?, ?, ?, ?)").run(
    id,
    name,
    input.kind,
    baseUrl,
  );

  if (typeof input.apiKey === "string" && input.apiKey.trim()) {
    setSecret(providerSecretAccount(id), input.apiKey.trim());
  }

  return toView(
    db.prepare("SELECT id, name, kind, base_url, enabled FROM providers WHERE id = ?").get(id) as ProviderRow,
  );
}

export function deleteProvider(db: AppDatabase, id: string): boolean {
  const result = db.prepare("DELETE FROM providers WHERE id = ?").run(id);
  deleteSecret(providerSecretAccount(id));
  return result.changes > 0;
}

function authHeaders(apiKey: string | null): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

export async function listModels(record: ProviderRecord): Promise<string[]> {
  if (record.kind === "ollama") {
    const response = await fetchWithTimeout(`${record.baseUrl}/api/tags`, {}, REQUEST_TIMEOUT_MS);
    const body = (await response.json()) as { models?: Array<{ name: string }> };
    return (body.models ?? []).map((model) => model.name);
  }

  const response = await fetchWithTimeout(
    `${record.baseUrl}/models`,
    { headers: authHeaders(record.apiKey) },
    REQUEST_TIMEOUT_MS,
  );
  const body = (await response.json()) as { data?: Array<{ id: string }> };
  return (body.data ?? []).map((model) => model.id);
}

export async function checkOllama(baseUrl = DEFAULT_BASE_URLS.ollama): Promise<{
  reachable: boolean;
  baseUrl: string;
  modelCount: number;
}> {
  try {
    const response = await fetchWithTimeout(`${baseUrl}/api/tags`, {}, 2500);
    const body = (await response.json()) as { models?: unknown[] };
    return { reachable: true, baseUrl, modelCount: body.models?.length ?? 0 };
  } catch {
    return { reachable: false, baseUrl, modelCount: 0 };
  }
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new HttpError(502, `Sağlayıcı ${response.status} döndürdü: ${text.slice(0, 300)}`);
  }
  return response;
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
