import { useEffect, useState } from "react";
import {
  createRagIndex,
  deleteRagIndex,
  fetchMemory,
  fetchRagIndexes,
  reindexRagIndex,
  searchRag,
  type RagIndex,
  type RagSource,
} from "../api";
import { WorkspacePicker } from "./WorkspacePicker";

type Props = {
  workspaceDir: string;
  onWorkspaceChange: (dir: string) => void;
};

const STATUS_LABEL: Record<RagIndex["status"], string> = {
  idle: "Bekliyor",
  indexing: "İndeksleniyor",
  ready: "Hazır",
  error: "Hata",
};

export function RagPanel({ workspaceDir, onWorkspaceChange }: Props) {
  const [indexes, setIndexes] = useState<RagIndex[]>([]);
  const [folder, setFolder] = useState(workspaceDir);
  const [selectedIndexId, setSelectedIndexId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<RagSource[]>([]);
  const [memory, setMemory] = useState<RagSource[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    const [indexRes, memoryRes] = await Promise.all([fetchRagIndexes(), fetchMemory()]);
    setIndexes(indexRes.indexes);
    setMemory(memoryRes.items);
    setSelectedIndexId((current) => current ?? indexRes.indexes.find((item) => item.status === "ready")?.id ?? null);
  }

  useEffect(() => {
    setFolder((current) => current || workspaceDir);
  }, [workspaceDir]);

  useEffect(() => {
    void refresh().catch((err) => {
      setError(err instanceof Error ? err.message : "RAG durumu alınamadı.");
    });
    const timer = window.setInterval(() => {
      void refresh().catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(timer);
  }, []);

  async function indexSelected() {
    const rootPath = folder.trim() || workspaceDir.trim();
    if (!rootPath) {
      setError("Önce bir klasör seçin.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createRagIndex({ rootPath });
      setSelectedIndexId(created.index.id);
      onWorkspaceChange(rootPath);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Klasör indekslenemedi.");
    } finally {
      setBusy(false);
    }
  }

  async function runSearch() {
    if (!query.trim()) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const folderIndex = indexes.find(
        (item) => item.rootPath.toLowerCase() === (folder.trim() || workspaceDir.trim()).toLowerCase(),
      );
      const result = await searchRag({
        query: query.trim(),
        indexId: selectedIndexId ?? folderIndex?.id ?? indexes.find((item) => item.status === "ready")?.id ?? null,
        rootPath: folder.trim() || workspaceDir.trim() || null,
        limit: 8,
      });
      setHits(result.hits);
      const memoryRes = await fetchMemory(query.trim());
      setMemory(memoryRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Arama yapılamadı.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel rag-panel">
      <h2>RAG ve bellek</h2>
      <p className="muted small">
        Bir proje veya not klasörünü indeksleyin. Python yan servisi açıksa LlamaIndex + Chroma ve yerel
        MiniLM kullanılır; kapalıysa Node SQLite FTS yedeği devreye girer. Görev sohbetinde “Bu klasöre
        göre yanıtla” açıkken yanıtlar bu parçalardan ve önceki işlerden kaynak gösterir.
      </p>

      <div className="rag-index-form">
        <WorkspacePicker value={folder} onChange={setFolder} disabled={busy} />
        <button type="button" className="studio-btn primary" disabled={busy} onClick={() => void indexSelected()}>
          {busy ? "İndeksleniyor…" : "Klasörü indeksle"}
        </button>
      </div>

      {error && <p className="error">{error}</p>}

      {indexes.length === 0 ? (
        <p className="muted">Henüz indeks yok. Çalışma klasörünü seçip indeksleyin.</p>
      ) : (
        <ul className="provider-list">
          {indexes.map((index) => (
            <li key={index.id}>
              <div>
                <button
                  type="button"
                  className={selectedIndexId === index.id ? "studio-btn active" : "studio-btn"}
                  onClick={() => setSelectedIndexId(index.id)}
                >
                  {selectedIndexId === index.id ? "Seçili" : "Seç"}
                </button>{" "}
                <strong>{index.label}</strong>
                <span className="muted"> · {STATUS_LABEL[index.status]}</span>
                <div className="muted small">{index.rootPath}</div>
                <div className="muted small">
                  {index.fileCount} dosya · {index.chunkCount} parça · vektör:{" "}
                  {index.embeddingMode === "python"
                    ? "Python MiniLM"
                    : index.embeddingMode === "provider"
                      ? "sağlayıcı"
                      : "yerel"}
                </div>
                {index.error && <div className="error small">{index.error}</div>}
              </div>
              <div className="rag-index-actions">
                <button
                  type="button"
                  className="studio-btn"
                  disabled={busy || index.status === "indexing"}
                  onClick={() => {
                    setBusy(true);
                    void reindexRagIndex(index.id)
                      .then(() => refresh())
                      .catch((err) => setError(err instanceof Error ? err.message : "Yeniden indekslenemedi."))
                      .finally(() => setBusy(false));
                  }}
                >
                  Yeniden indeksle
                </button>
                <button
                  type="button"
                  className="studio-btn danger-btn"
                  disabled={busy}
                  onClick={() => {
                    void deleteRagIndex(index.id)
                      .then(() => refresh())
                      .catch((err) => setError(err instanceof Error ? err.message : "İndeks silinemedi."));
                  }}
                >
                  Sil
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <label>
        İndekste ara
        <div className="rag-index-form">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Örn. SQLite şeması nasıl kuruluyor?"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void runSearch();
              }
            }}
          />
          <button type="button" className="studio-btn" disabled={busy || !query.trim()} onClick={() => void runSearch()}>
            Ara
          </button>
        </div>
      </label>

      {hits.length > 0 && (
        <div className="rag-hit-list">
          <strong className="small">Kaynak parçalar</strong>
          {hits.map((hit, idx) => (
            <article key={`${hit.path}-${idx}`} className="rag-hit">
              <div className="small">
                <code>
                  {hit.path}
                  {hit.startLine ? `:${hit.startLine}-${hit.endLine}` : ""}
                </code>
                <span className="muted"> · {hit.score.toFixed(2)}</span>
              </div>
              <p className="small muted">{hit.snippet}</p>
            </article>
          ))}
        </div>
      )}

      {memory.length > 0 && (
        <div className="rag-hit-list">
          <strong className="small">Kısa bellek</strong>
          {memory.map((item, idx) => (
            <article key={`${item.path}-${idx}`} className="rag-hit">
              <div className="small">{item.path}</div>
              <p className="small muted">{item.snippet}</p>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
