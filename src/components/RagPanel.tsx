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
import { ConfirmDialog, EmptyState, EnumBadge, StatusBadge, useToast } from "./ui";

type Props = {
  workspaceDir: string;
  onWorkspaceChange: (dir: string) => void;
};

export function RagPanel({ workspaceDir, onWorkspaceChange }: Props) {
  const { pushToast } = useToast();
  const [indexes, setIndexes] = useState<RagIndex[]>([]);
  const [folder, setFolder] = useState(workspaceDir);
  const [selectedIndexId, setSelectedIndexId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<RagSource[]>([]);
  const [memory, setMemory] = useState<RagSource[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RagIndex | null>(null);

  async function refresh() {
    const [indexRes, memoryRes] = await Promise.all([fetchRagIndexes(), fetchMemory()]);
    setIndexes(indexRes.indexes);
    setMemory(memoryRes.items);
    setSelectedIndexId(
      (current) => current ?? indexRes.indexes.find((item) => item.status === "ready")?.id ?? null,
    );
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
      pushToast({ title: "Klasör indeksleme başlatıldı", body: rootPath, tone: "success" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Klasör indekslenemedi.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmDeleteIndex() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await deleteRagIndex(target.id);
      await refresh();
      pushToast({ title: "RAG indeksi silindi", body: target.label, tone: "info" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "İndeks silinemedi.");
    }
  }

  async function runSearch() {
    if (!query.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const folderIndex = indexes.find(
        (item) => item.rootPath.toLowerCase() === (folder.trim() || workspaceDir.trim()).toLowerCase(),
      );
      const result = await searchRag({
        query: query.trim(),
        indexId:
          selectedIndexId ??
          folderIndex?.id ??
          indexes.find((item) => item.status === "ready")?.id ??
          null,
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
    <div className="ui-workspace-scroll">
      <div className="ui-workspace-container">
        {error && (
          <div className="banner" style={{ margin: 0 }}>
            <span className="error">{error}</span>
          </div>
        )}

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(320px, 1fr) minmax(360px, 1.15fr)",
            gap: 16,
            alignItems: "start",
          }}
        >
          {/* Sol Sütun: Klasör İndeksleme & İndeks Listesi */}
          <section className="ui-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div>
                <h3 style={{ fontSize: 15, fontWeight: 600 }}>Klasör İndeksleri</h3>
                <p className="small muted">
                  Python yan servisi açıksa LlamaIndex + Chroma MiniLM; kapalıysa SQLite FTS5 kullanılır.
                </p>
              </div>
              <StatusBadge tone="info">{indexes.length} indeks</StatusBadge>
            </div>

            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <div style={{ flex: 1, minWidth: 180 }}>
                <WorkspacePicker value={folder} onChange={setFolder} disabled={busy} />
              </div>
              <button
                type="button"
                className="ui-btn ui-btn--primary"
                disabled={busy}
                onClick={() => void indexSelected()}
              >
                {busy ? "İndeksleniyor..." : "Klasörü İndeksle"}
              </button>
            </div>

            {indexes.length === 0 ? (
              <EmptyState
                icon="📚"
                title="Henüz indeks yok"
                description="Bir proje veya not klasörü seçip indekslediğinizde görev sohbetinde kaynak gösterimi aktif olur."
              />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {indexes.map((index) => {
                  const selected = selectedIndexId === index.id;
                  return (
                    <div
                      key={index.id}
                      style={{
                        padding: "11px 12px",
                        borderRadius: "var(--radius-sm)",
                        background: selected ? "var(--accent-soft)" : "var(--surface-1)",
                        border: selected
                          ? "1px solid var(--accent-border)"
                          : "1px solid var(--border-subtle)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                          <strong style={{ fontSize: 13.5 }}>{index.label}</strong>
                          <EnumBadge value={index.status} dot />
                        </div>
                        <button
                          type="button"
                          className={`ui-btn ui-btn--sm ${selected ? "ui-btn--primary" : ""}`}
                          onClick={() => setSelectedIndexId(index.id)}
                        >
                          {selected ? "Seçili" : "Seç"}
                        </button>
                      </div>

                      <div className="small mono muted" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                        {index.rootPath}
                      </div>

                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                        <span className="small muted">
                          {index.fileCount} dosya · {index.chunkCount} parça ·{" "}
                          {index.embeddingMode === "python"
                            ? "Python MiniLM"
                            : index.embeddingMode === "provider"
                              ? "Sağlayıcı"
                              : "Yerel FTS5"}
                        </span>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            type="button"
                            className="ui-btn ui-btn--sm"
                            disabled={busy || index.status === "indexing"}
                            onClick={() => {
                              setBusy(true);
                              void reindexRagIndex(index.id)
                                .then(() => refresh())
                                .then(() => pushToast({ title: "Yeniden indeksleme başlatıldı", tone: "info" }))
                                .catch((err) =>
                                  setError(err instanceof Error ? err.message : "Yeniden indekslenemedi."),
                                )
                                .finally(() => setBusy(false));
                            }}
                          >
                            Yenile
                          </button>
                          <button
                            type="button"
                            className="ui-btn ui-btn--danger ui-btn--sm"
                            disabled={busy}
                            onClick={() => setDeleteTarget(index)}
                          >
                            Sil
                          </button>
                        </div>
                      </div>

                      {index.error && <div className="error small">{index.error}</div>}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Sağ Sütun: Semantik / FTS Arama Sonuçları */}
          <section className="ui-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div>
              <h3 style={{ fontSize: 15, fontWeight: 600 }}>İndeks ve Bağlam Araması</h3>
              <p className="small muted">
                Seçili indeksteki kaynak parçalarını ve ilişkili kısa bellek kayıtlarını test edin.
              </p>
            </div>

            <div style={{ display: "flex", gap: 8 }}>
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
              <button
                type="button"
                className="ui-btn ui-btn--primary"
                disabled={busy || !query.trim()}
                onClick={() => void runSearch()}
              >
                Ara
              </button>
            </div>

            {hits.length === 0 ? (
              <EmptyState
                icon="🔎"
                title="Arama sonucu yok"
                description="Bir sorgu yazıp Enter'a bastığınızda eşleşen dosya satırları ve benzerlik skorları burada görünür."
              />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div className="small muted" style={{ fontWeight: 600 }}>
                  Kaynak Parçalar ({hits.length})
                </div>
                {hits.map((hit, idx) => (
                  <article
                    key={`${hit.path}-${idx}`}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "var(--radius-sm)",
                      background: "var(--surface-1)",
                      border: "1px solid var(--border-subtle)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 5,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <code className="small mono" style={{ color: "var(--accent-text)" }}>
                        {hit.path}
                        {hit.startLine ? `:${hit.startLine}-${hit.endLine}` : ""}
                      </code>
                      <StatusBadge tone="info">{hit.score.toFixed(2)}</StatusBadge>
                    </div>
                    <p className="small muted" style={{ whiteSpace: "pre-wrap", lineHeight: 1.45 }}>
                      {hit.snippet}
                    </p>
                  </article>
                ))}
              </div>
            )}

            {memory.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="small muted" style={{ fontWeight: 600 }}>
                  İlgili Kısa Bellek ({memory.length})
                </div>
                {memory.slice(0, 4).map((item, idx) => (
                  <article
                    key={`${item.path}-${idx}`}
                    style={{
                      padding: "8px 10px",
                      borderRadius: "var(--radius-sm)",
                      background: "var(--surface-1)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="small mono muted">{item.path}</div>
                    <p className="small" style={{ marginTop: 3 }}>
                      {item.snippet}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>

        <ConfirmDialog
          open={Boolean(deleteTarget)}
          title="RAG indeksini sil"
          message={`"${deleteTarget?.label ?? ""}" indeksini silmek istediğinize emin misiniz? Dosyalarınız silinmez, yalnızca arama indeksi kaldırılır.`}
          confirmLabel="Sil"
          danger
          onConfirm={() => void confirmDeleteIndex()}
          onCancel={() => setDeleteTarget(null)}
        />
      </div>
    </div>
  );
}
