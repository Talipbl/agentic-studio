import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, relative, resolve } from "node:path";
import type { AppDatabase } from "./db.ts";
import {
  cosineSimilarity,
  embedLocal,
  embedTexts,
  parseEmbedding,
  resolveProviderEmbedder,
  type EmbeddingMode,
} from "./embeddings.ts";
import { HttpError } from "./providers.ts";
import { getProject } from "./projects.ts";
import {
  ensureRagSidecar,
  getRagSidecarHealth,
  sidecarDelete,
  sidecarIngest,
  sidecarRetrieve,
} from "./rag-sidecar.ts";

export type RagIndexStatus = "idle" | "indexing" | "ready" | "error";

export type RagIndexView = {
  id: string;
  rootPath: string;
  label: string;
  status: RagIndexStatus;
  fileCount: number;
  chunkCount: number;
  embeddingMode: EmbeddingMode;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export type RagSource = {
  kind: "file" | "memory";
  path: string;
  startLine?: number;
  endLine?: number;
  snippet: string;
  score: number;
};

export type GroundingContext = {
  text: string;
  sources: RagSource[];
  index: RagIndexView | null;
};

type IndexRow = {
  id: string;
  root_path: string;
  label: string;
  status: string;
  file_count: number;
  chunk_count: number;
  embedding_mode: string;
  error: string | null;
  created_at: string;
  updated_at: string;
};

type ChunkRow = {
  id: string;
  index_id: string;
  rel_path: string;
  start_line: number;
  end_line: number;
  content: string;
  embedding_json: string | null;
};

type MemoryRow = {
  id: string;
  kind: string;
  source_id: string | null;
  project_id: string | null;
  title: string;
  content: string;
  embedding_json: string | null;
  created_at: string;
};

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "dist-ssr",
  ".data",
  "target",
  "gen",
  "coverage",
  ".next",
  ".turbo",
  ".cache",
]);

const TEXT_EXTENSIONS = new Set([
  ".md",
  ".txt",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".css",
  ".html",
  ".yml",
  ".yaml",
  ".toml",
  ".sql",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".h",
  ".cpp",
  ".xml",
  ".csv",
  ".ini",
  ".env.example",
]);

const MAX_FILE_BYTES = 262_144;
const MAX_FILES = 4000;
const CHUNK_SIZE = 900;
const CHUNK_OVERLAP = 140;
const MEMORY_KEEP = 200;

const indexingLocks = new Set<string>();

function toIndex(row: IndexRow): RagIndexView {
  return {
    id: row.id,
    rootPath: row.root_path,
    label: row.label,
    status: (row.status as RagIndexStatus) || "idle",
    fileCount: Number(row.file_count ?? 0),
    chunkCount: Number(row.chunk_count ?? 0),
    embeddingMode:
      row.embedding_mode === "provider" || row.embedding_mode === "python"
        ? row.embedding_mode
        : "local",
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeRoot(rootPath: string): string {
  const resolved = resolve(rootPath.trim());
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new HttpError(400, "İndekslenecek klasör bulunamadı.");
  }
  return resolved;
}

function isTextFile(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase();
  if (TEXT_EXTENSIONS.has(ext)) {
    return true;
  }
  const name = basename(filePath).toLowerCase();
  return name === "readme" || name === "license" || name === "dockerfile";
}

async function walkTextFiles(root: string): Promise<string[]> {
  const files: string[] = [];

  async function walk(dir: string): Promise<void> {
    if (files.length >= MAX_FILES) {
      return;
    }
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= MAX_FILES) {
        return;
      }
      if (entry.name.startsWith(".")) {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          await walk(full);
        }
        continue;
      }
      if (!entry.isFile() || !isTextFile(full)) {
        continue;
      }
      const info = await stat(full);
      if (info.size <= 0 || info.size > MAX_FILE_BYTES) {
        continue;
      }
      files.push(full);
    }
  }

  await walk(root);
  return files;
}

function chunkText(content: string): Array<{ startLine: number; endLine: number; content: string }> {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const chunks: Array<{ startLine: number; endLine: number; content: string }> = [];
  let buffer: string[] = [];
  let startLine = 1;
  let size = 0;

  const flush = (endLine: number) => {
    const text = buffer.join("\n").trim();
    if (text) {
      chunks.push({ startLine, endLine, content: text });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    buffer.push(line);
    size += line.length + 1;
    if (size >= CHUNK_SIZE) {
      flush(i + 1);
      const overlap: string[] = [];
      let overlapSize = 0;
      for (let j = buffer.length - 1; j >= 0; j--) {
        overlap.unshift(buffer[j]);
        overlapSize += buffer[j].length + 1;
        if (overlapSize >= CHUNK_OVERLAP) {
          break;
        }
      }
      buffer = overlap;
      startLine = i + 2 - overlap.length;
      size = overlapSize;
    }
  }
  if (buffer.length > 0) {
    flush(lines.length);
  }
  return chunks;
}

function ftsQuery(query: string): string | null {
  const tokens = query.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? [];
  if (tokens.length === 0) {
    return null;
  }
  return tokens
    .slice(0, 12)
    .map((token) => `"${token.replace(/"/g, "")}"`)
    .join(" OR ");
}

function snippetOf(text: string, max = 420): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

export function listRagIndexes(db: AppDatabase): RagIndexView[] {
  const rows = db
    .prepare("SELECT * FROM rag_indexes ORDER BY updated_at DESC, created_at DESC")
    .all() as IndexRow[];
  return rows.map(toIndex);
}

export function getRagIndex(db: AppDatabase, id: string): RagIndexView | null {
  const row = db.prepare("SELECT * FROM rag_indexes WHERE id = ?").get(id) as IndexRow | undefined;
  return row ? toIndex(row) : null;
}

export function findRagIndexByRoot(db: AppDatabase, rootPath: string): RagIndexView | null {
  try {
    const resolved = resolve(rootPath.trim());
    const row = db.prepare("SELECT * FROM rag_indexes WHERE root_path = ?").get(resolved) as
      | IndexRow
      | undefined;
    return row ? toIndex(row) : null;
  } catch {
    return null;
  }
}

function upsertIndexRow(db: AppDatabase, rootPath: string, label?: string): RagIndexView {
  const existing = findRagIndexByRoot(db, rootPath);
  if (existing) {
    if (label?.trim()) {
      db.prepare(
        "UPDATE rag_indexes SET label = ?, updated_at = datetime('now') WHERE id = ?",
      ).run(label.trim(), existing.id);
      return getRagIndex(db, existing.id)!;
    }
    return existing;
  }
  const id = randomUUID();
  db.prepare(
    `INSERT INTO rag_indexes (id, root_path, label, status)
     VALUES (?, ?, ?, 'idle')`,
  ).run(id, rootPath, label?.trim() || basename(rootPath) || rootPath);
  return getRagIndex(db, id)!;
}

function clearIndexChunks(db: AppDatabase, indexId: string): void {
  db.prepare("DELETE FROM rag_chunks_fts WHERE index_id = ?").run(indexId);
  db.prepare("DELETE FROM rag_chunks WHERE index_id = ?").run(indexId);
}

export async function indexFolder(
  db: AppDatabase,
  input: { rootPath: string; label?: string },
): Promise<RagIndexView> {
  const rootPath = normalizeRoot(input.rootPath);
  const index = upsertIndexRow(db, rootPath, input.label);
  if (indexingLocks.has(index.id)) {
    return getRagIndex(db, index.id)!;
  }

  indexingLocks.add(index.id);
  db.prepare(
    `UPDATE rag_indexes
     SET status = 'indexing', error = NULL, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(index.id);

  try {
    const sidecarReady = await ensureRagSidecar();
    if (sidecarReady) {
      try {
        const indexed = await sidecarIngest({
          rootPath,
          indexId: index.id,
          label: input.label,
        });
        const fallback = await persistNodeChunks(db, index.id, rootPath, { forceLocal: true });
        db.prepare(
          `UPDATE rag_indexes
           SET status = 'ready', file_count = ?, chunk_count = ?, embedding_mode = 'python', error = NULL, updated_at = datetime('now')
           WHERE id = ?`,
        ).run(indexed.fileCount || fallback.fileCount, indexed.chunkCount || fallback.chunkCount, index.id);
        return getRagIndex(db, index.id)!;
      } catch {
        // Python yan servisi başarısızsa Node FTS indeksine düş
      }
    }

    const indexed = await persistNodeChunks(db, index.id, rootPath);
    db.prepare(
      `UPDATE rag_indexes
       SET status = 'ready', file_count = ?, chunk_count = ?, embedding_mode = ?, error = NULL, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(indexed.fileCount, indexed.chunkCount, indexed.embeddingMode, index.id);
    return getRagIndex(db, index.id)!;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Klasör indekslenemedi.";
    db.prepare(
      `UPDATE rag_indexes
       SET status = 'error', error = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(message, index.id);
    throw error instanceof HttpError ? error : new HttpError(500, message);
  } finally {
    indexingLocks.delete(index.id);
  }
}

export async function ensureRagIndex(
  db: AppDatabase,
  rootPath: string,
): Promise<RagIndexView | null> {
  if (!rootPath.trim()) {
    return null;
  }
  try {
    const resolved = normalizeRoot(rootPath);
    const existing = findRagIndexByRoot(db, resolved);
    if (existing?.status === "ready" && existing.chunkCount > 0) {
      return existing;
    }
    if (existing?.status === "indexing") {
      return existing;
    }
    return await indexFolder(db, { rootPath: resolved });
  } catch {
    return findRagIndexByRoot(db, rootPath);
  }
}

async function persistNodeChunks(
  db: AppDatabase,
  indexId: string,
  rootPath: string,
  options?: { forceLocal?: boolean },
): Promise<{ fileCount: number; chunkCount: number; embeddingMode: EmbeddingMode }> {
  const files = await walkTextFiles(rootPath);
  const prepared: Array<{
    relPath: string;
    startLine: number;
    endLine: number;
    content: string;
  }> = [];

  for (const file of files) {
    const raw = await readFile(file, "utf8").catch(() => "");
    if (!raw.trim() || raw.includes("\u0000")) {
      continue;
    }
    const relPath = relative(rootPath, file).replace(/\\/g, "/");
    for (const chunk of chunkText(raw)) {
      prepared.push({ relPath, ...chunk });
    }
  }

  const provider = options?.forceLocal ? null : await resolveProviderEmbedder(db);
  const embedded = await embedTexts(
    prepared.map((chunk) => `${chunk.relPath}\n${chunk.content}`),
    provider,
  );

  clearIndexChunks(db, indexId);
  const insertChunk = db.prepare(
    `INSERT INTO rag_chunks (id, index_id, rel_path, start_line, end_line, content, embedding_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertFts = db.prepare(
    `INSERT INTO rag_chunks_fts (chunk_id, index_id, rel_path, content)
     VALUES (?, ?, ?, ?)`,
  );

  db.exec("BEGIN");
  try {
    for (let i = 0; i < prepared.length; i++) {
      const chunk = prepared[i];
      const id = randomUUID();
      insertChunk.run(
        id,
        indexId,
        chunk.relPath,
        chunk.startLine,
        chunk.endLine,
        chunk.content,
        JSON.stringify(embedded.vectors[i] ?? embedLocal(chunk.content)),
      );
      insertFts.run(id, indexId, chunk.relPath, chunk.content);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return { fileCount: files.length, chunkCount: prepared.length, embeddingMode: embedded.mode };
}

export async function deleteRagIndex(db: AppDatabase, id: string): Promise<boolean> {
  const existing = getRagIndex(db, id);
  if (!existing) {
    return false;
  }
  try {
    if ((await getRagSidecarHealth()).reachable) {
      await sidecarDelete(id);
    }
  } catch {
    // Chroma koleksiyonu silinemese de SQLite kaydı kalkar
  }
  clearIndexChunks(db, id);
  db.prepare("DELETE FROM rag_indexes WHERE id = ?").run(id);
  return true;
}

function loadChunks(db: AppDatabase, indexId: string): ChunkRow[] {
  return db
    .prepare(
      `SELECT id, index_id, rel_path, start_line, end_line, content, embedding_json
       FROM rag_chunks WHERE index_id = ?`,
    )
    .all(indexId) as ChunkRow[];
}

export async function searchRagIndex(
  db: AppDatabase,
  input: { query: string; indexId?: string | null; rootPath?: string | null; limit?: number },
): Promise<{ index: RagIndexView | null; hits: RagSource[] }> {
  const query = input.query.trim();
  const limit = Math.max(1, Math.min(input.limit ?? 6, 20));
  const index = input.indexId
    ? getRagIndex(db, input.indexId)
    : input.rootPath
      ? findRagIndexByRoot(db, input.rootPath)
      : listRagIndexes(db)[0] ?? null;

  if (!index || index.status !== "ready" || !query) {
    return { index, hits: [] };
  }

  if (index.embeddingMode === "python") {
    try {
      if ((await getRagSidecarHealth()).reachable) {
        const hits = await sidecarRetrieve({ query, indexId: index.id, limit });
        return { index, hits };
      }
    } catch {
      // Python retrieve başarısızsa Node FTS yedeğine düş
    }
  }

  const chunks = loadChunks(db, index.id);
  if (chunks.length === 0) {
    return { index, hits: [] };
  }

  const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
  const scores = new Map<string, number>();
  const match = ftsQuery(query);
  if (match) {
    try {
      const rows = db
        .prepare(
          `SELECT chunk_id, bm25(rag_chunks_fts) AS rank
           FROM rag_chunks_fts
           WHERE rag_chunks_fts MATCH ? AND index_id = ?
           ORDER BY rank
           LIMIT 32`,
        )
        .all(match, index.id) as Array<{ chunk_id: string; rank: number }>;
      for (const row of rows) {
        const ftsScore = 1 / (1 + Math.abs(Number(row.rank) || 0));
        scores.set(row.chunk_id, (scores.get(row.chunk_id) ?? 0) + ftsScore * 0.55);
      }
    } catch {
      // FTS sorgusu geçersizse vektör aramasına düş
    }
  }

  let queryVec = embedLocal(query);
  if (index.embeddingMode === "provider") {
    const provider = await resolveProviderEmbedder(db);
    if (provider) {
      const embedded = await embedTexts([query], provider);
      if (embedded.mode === "provider" && embedded.vectors[0]) {
        queryVec = embedded.vectors[0];
      }
    }
  }
  for (const chunk of chunks) {
    const stored = parseEmbedding(chunk.embedding_json);
    const vector =
      stored && stored.length === queryVec.length
        ? stored
        : embedLocal(`${chunk.rel_path}\n${chunk.content}`);
    const comparableQuery = vector.length === queryVec.length ? queryVec : embedLocal(query);
    const semantic = Math.max(0, cosineSimilarity(comparableQuery, vector));
    scores.set(chunk.id, (scores.get(chunk.id) ?? 0) + semantic * 0.45);
  }

  const hits = [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id, score]) => {
      const chunk = byId.get(id)!;
      return {
        kind: "file" as const,
        path: chunk.rel_path,
        startLine: chunk.start_line,
        endLine: chunk.end_line,
        snippet: snippetOf(chunk.content),
        score: Number(score.toFixed(4)),
      };
    })
    .filter((hit) => hit.score > 0.02);

  return { index, hits };
}

function clearMemoryFts(db: AppDatabase, itemId: string): void {
  db.prepare("DELETE FROM memory_items_fts WHERE item_id = ?").run(itemId);
}

export function recordMemoryItem(
  db: AppDatabase,
  input: {
    kind: "chat" | "task" | "decision" | "note";
    sourceId?: string | null;
    projectId?: string | null;
    title: string;
    content: string;
  },
): void {
  const title = input.title.trim().slice(0, 160) || "Bellek";
  const content = input.content.trim().slice(0, 4000);
  if (!content) {
    return;
  }
  const id = randomUUID();
  const embedding = embedLocal(`${title}\n${content}`);
  db.prepare(
    `INSERT INTO memory_items (id, kind, source_id, project_id, title, content, embedding_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.kind, input.sourceId ?? null, input.projectId ?? null, title, content, JSON.stringify(embedding));
  db.prepare(
    `INSERT INTO memory_items_fts (item_id, project_id, title, content)
     VALUES (?, ?, ?, ?)`,
  ).run(id, input.projectId ?? "", title, content);

  const extra = db
    .prepare(
      `SELECT id FROM memory_items
       ORDER BY created_at DESC
       LIMIT -1 OFFSET ?`,
    )
    .all(MEMORY_KEEP) as Array<{ id: string }>;
  for (const row of extra) {
    clearMemoryFts(db, row.id);
    db.prepare("DELETE FROM memory_items WHERE id = ?").run(row.id);
  }
}

export function searchMemory(
  db: AppDatabase,
  input: { query: string; projectId?: string | null; limit?: number },
): RagSource[] {
  const query = input.query.trim();
  const limit = Math.max(1, Math.min(input.limit ?? 4, 12));
  const rows = (
    input.projectId
      ? db
          .prepare(
            `SELECT * FROM memory_items
             WHERE project_id = ? OR project_id IS NULL
             ORDER BY created_at DESC
             LIMIT 80`,
          )
          .all(input.projectId)
      : db.prepare("SELECT * FROM memory_items ORDER BY created_at DESC LIMIT 80").all()
  ) as MemoryRow[];

  if (rows.length === 0) {
    return [];
  }

  const scores = new Map<string, number>();
  const match = ftsQuery(query);
  if (match) {
    try {
      const ftsRows = db
        .prepare(
          `SELECT item_id, bm25(memory_items_fts) AS rank
           FROM memory_items_fts
           WHERE memory_items_fts MATCH ?
           ORDER BY rank
           LIMIT 24`,
        )
        .all(match) as Array<{ item_id: string; rank: number }>;
      for (const row of ftsRows) {
        scores.set(row.item_id, 1 / (1 + Math.abs(Number(row.rank) || 0)));
      }
    } catch {
      // yoksay
    }
  }

  const queryVec = embedLocal(query || "bellek");
  const ranked = rows
    .map((row, index) => {
      const stored = parseEmbedding(row.embedding_json) ?? embedLocal(`${row.title}\n${row.content}`);
      const semantic = Math.max(0, cosineSimilarity(queryVec, stored.length === queryVec.length ? stored : embedLocal(row.content)));
      const recency = 1 / (index + 1);
      const score = (scores.get(row.id) ?? 0) * 0.5 + semantic * 0.35 + recency * 0.15;
      return { row, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return ranked.map(({ row, score }) => ({
    kind: "memory" as const,
    path: row.title,
    snippet: snippetOf(row.content, 360),
    score: Number(score.toFixed(4)),
  }));
}

export async function buildGroundingContext(
  db: AppDatabase,
  input: {
    query: string;
    workspaceDir?: string | null;
    projectId?: string | null;
    ragEnabled?: boolean;
    ragIndexId?: string | null;
    autoIndex?: boolean;
  },
): Promise<GroundingContext> {
  const sources: RagSource[] = [];
  const parts: string[] = [];
  const query = input.query.trim();

  if (input.projectId) {
    const project = getProject(db, input.projectId);
    if (project) {
      parts.push(
        [`[Proje Bağlamı: ${project.name}]`, project.description ? `Proje açıklaması: ${project.description}` : ""]
          .filter(Boolean)
          .join("\n"),
      );
    }
  }

  const memoryHits = searchMemory(db, { query, projectId: input.projectId, limit: 4 });
  if (memoryHits.length > 0) {
    sources.push(...memoryHits);
    parts.push(
      [
        "[Kısa bellek — önceki işler ve kararlar]",
        ...memoryHits.map((hit, i) => `${i + 1}. ${hit.path}: ${hit.snippet}`),
      ].join("\n"),
    );
  }

  let index: RagIndexView | null = null;
  const ragEnabled = input.ragEnabled !== false;
  if (ragEnabled) {
    if (input.ragIndexId) {
      index = getRagIndex(db, input.ragIndexId);
    } else if (input.workspaceDir) {
      index = input.autoIndex === false
        ? findRagIndexByRoot(db, input.workspaceDir)
        : await ensureRagIndex(db, input.workspaceDir);
    }
    if (index?.status === "ready" && query) {
      const result = await searchRagIndex(db, { query, indexId: index.id, limit: 6 });
      if (result.hits.length > 0) {
        sources.push(...result.hits);
        parts.push(
          [
            `[Klasör RAG bağlamı: ${index.label}]`,
            "Aşağıdaki parçalar seçilen klasörden getirildi. Yanıtında kullandığın kaynakları dosya yolu ve satır aralığıyla belirt.",
            ...result.hits.map(
              (hit, i) =>
                `[${i + 1}] ${hit.path}:${hit.startLine}-${hit.endLine}\n${hit.snippet}`,
            ),
          ].join("\n\n"),
        );
      } else {
        parts.push(`[Klasör RAG bağlamı: ${index.label}] Bu sorgu için eşleşen parça bulunamadı.`);
      }
    } else if (index?.status === "indexing") {
      parts.push(`[Klasör RAG bağlamı] ${index.label} şu anda indeksleniyor.`);
    }
  }

  return { text: parts.join("\n\n"), sources, index };
}

export function formatSourcesForAnswer(sources: RagSource[]): string {
  const files = sources.filter((source) => source.kind === "file");
  if (files.length === 0) {
    return "";
  }
  return [
    "Kaynaklar:",
    ...files.map((source) => `- ${source.path}:${source.startLine}-${source.endLine}`),
  ].join("\n");
}
