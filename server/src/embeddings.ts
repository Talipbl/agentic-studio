import { fetchWithTimeout, listProviders, getProviderRecord, type ProviderRecord } from "./providers.ts";
import type { AppDatabase } from "./db.ts";

export const EMBED_DIM = 256;

export type EmbeddingMode = "local" | "provider" | "python";

function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? [];
}

function fnv1a(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function l2Normalize(values: number[]): number[] {
  let sum = 0;
  for (const value of values) {
    sum += value * value;
  }
  const norm = Math.sqrt(sum) || 1;
  return values.map((value) => value / norm);
}

export function embedLocal(text: string): number[] {
  const vec = new Array<number>(EMBED_DIM).fill(0);
  const tokens = tokenize(text);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const hash = fnv1a(token);
    vec[hash % EMBED_DIM] += (hash & 1) === 0 ? 1 : -1;
    if (i + 1 < tokens.length) {
      const gram = `${token}_${tokens[i + 1]}`;
      const gramHash = fnv1a(gram);
      vec[gramHash % EMBED_DIM] += (gramHash & 1) === 0 ? 0.6 : -0.6;
    }
  }
  return l2Normalize(vec);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
  }
  return dot;
}

export function parseEmbedding(raw: string | null | undefined): number[] | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return null;
    }
    return parsed.map((value) => Number(value) || 0);
  } catch {
    return null;
  }
}

function pickEmbedModel(kind: ProviderRecord["kind"], models: string[]): string | null {
  const lowered = models.map((model) => model.toLowerCase());
  const preferred = [
    "nomic-embed-text",
    "nomic-embed-text:latest",
    "mxbai-embed-large",
    "text-embedding-3-small",
    "text-embedding-3-large",
    "text-embedding-ada-002",
  ];
  for (const name of preferred) {
    const index = lowered.indexOf(name);
    if (index >= 0) {
      return models[index];
    }
  }
  const fuzzy = models.find((model) => /embed/i.test(model));
  if (fuzzy) {
    return fuzzy;
  }
  return kind === "openai-compatible" ? "text-embedding-3-small" : null;
}

async function embedWithProvider(record: ProviderRecord, model: string, texts: string[]): Promise<number[][]> {
  if (record.kind === "ollama") {
    const vectors: number[][] = [];
    for (const text of texts) {
      const response = await fetchWithTimeout(
        `${record.baseUrl}/api/embeddings`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model, prompt: text }),
        },
        20_000,
      );
      const body = (await response.json()) as { embedding?: number[] };
      if (!body.embedding?.length) {
        throw new Error("Ollama embedding yanıtı boş.");
      }
      vectors.push(l2Normalize(body.embedding));
    }
    return vectors;
  }

  const response = await fetchWithTimeout(
    `${record.baseUrl}/embeddings`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(record.apiKey ? { Authorization: `Bearer ${record.apiKey}` } : {}),
      },
      body: JSON.stringify({ model, input: texts }),
    },
    30_000,
  );
  const body = (await response.json()) as { data?: Array<{ embedding?: number[]; index?: number }> };
  const rows = [...(body.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  if (rows.length !== texts.length || rows.some((row) => !row.embedding?.length)) {
    throw new Error("Sağlayıcı embedding yanıtı eksik.");
  }
  return rows.map((row) => l2Normalize(row.embedding ?? []));
}

export async function resolveProviderEmbedder(
  db: AppDatabase,
): Promise<{ record: ProviderRecord; model: string } | null> {
  for (const provider of listProviders(db)) {
    if (!provider.enabled) {
      continue;
    }
    const record = getProviderRecord(db, provider.id);
    if (!record) {
      continue;
    }
    try {
      const models =
        record.kind === "ollama"
          ? ((await (
              await fetchWithTimeout(`${record.baseUrl}/api/tags`, {}, 2500)
            ).json()) as { models?: Array<{ name: string }> }).models?.map((item) => item.name) ?? []
          : [];
      const model = pickEmbedModel(record.kind, models);
      if (!model) {
        continue;
      }
      await embedWithProvider(record, model, ["ping"]);
      return { record, model };
    } catch {
      // Bu sağlayıcı embedding veremiyorsa yerelde devam et
    }
  }
  return null;
}

export async function embedTexts(
  texts: string[],
  provider: { record: ProviderRecord; model: string } | null,
): Promise<{ vectors: number[][]; mode: EmbeddingMode }> {
  if (provider && texts.length > 0) {
    try {
      const vectors: number[][] = [];
      const batchSize = provider.record.kind === "ollama" ? 1 : 16;
      for (let i = 0; i < texts.length; i += batchSize) {
        const batch = texts.slice(i, i + batchSize);
        vectors.push(...(await embedWithProvider(provider.record, provider.model, batch)));
      }
      return { vectors, mode: "provider" };
    } catch {
      // Sağlayıcı düşerse yerel vektöre dön
    }
  }
  return { vectors: texts.map((text) => embedLocal(text)), mode: "local" };
}
