import { useCallback, useEffect, useState } from "react";
import {
  createProjectDecision,
  deleteProjectDecision,
  fetchMemory,
  fetchProjectDecisions,
  fetchProjects,
  type Project,
  type ProjectDecision,
  type RagSource,
} from "../api";
import { ConfirmDialog, EmptyState, RefreshIcon, StatusBadge, useToast } from "./ui";

export function KnowledgeDecisionsPanel() {
  const { pushToast } = useToast();
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [decisions, setDecisions] = useState<ProjectDecision[]>([]);
  const [memoryItems, setMemoryItems] = useState<RagSource[]>([]);
  const [newTitle, setNewTitle] = useState("");
  const [newSummary, setNewSummary] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProjectDecision | null>(null);

  const loadBase = useCallback(async () => {
    const [projRes, memRes] = await Promise.all([
      fetchProjects().catch(() => ({ projects: [] })),
      fetchMemory().catch(() => ({ items: [] })),
    ]);
    setProjects(projRes.projects);
    setMemoryItems(memRes.items);
    setSelectedProjectId((prev) => prev || projRes.projects[0]?.id || "");
  }, []);

  const loadDecisions = useCallback(async (projectId: string) => {
    if (!projectId) {
      setDecisions([]);
      return;
    }
    const res = await fetchProjectDecisions(projectId).catch(() => ({ decisions: [] }));
    setDecisions(res.decisions);
  }, []);

  useEffect(() => {
    void loadBase();
  }, [loadBase]);

  useEffect(() => {
    void loadDecisions(selectedProjectId);
  }, [selectedProjectId, loadDecisions]);

  async function handleAddDecision(e: React.FormEvent) {
    e.preventDefault();
    const title = newTitle.trim();
    const summary = newSummary.trim() || title;
    if (!title || !selectedProjectId || saving) return;
    setSaving(true);
    try {
      await createProjectDecision(selectedProjectId, { title, summary });
      setNewTitle("");
      setNewSummary("");
      await loadDecisions(selectedProjectId);
      pushToast({ title: "Proje kararı kaydedildi", tone: "success" });
    } catch (err) {
      pushToast({
        title: "Karar eklenemedi",
        body: err instanceof Error ? err.message : String(err),
        tone: "danger",
      });
    } finally {
      setSaving(false);
    }
  }

  async function confirmDeleteDecision() {
    if (!deleteTarget || !selectedProjectId) return;
    try {
      await deleteProjectDecision(selectedProjectId, deleteTarget.id);
      setDeleteTarget(null);
      await loadDecisions(selectedProjectId);
      pushToast({ title: "Proje kararı silindi", tone: "info" });
    } catch (err) {
      pushToast({
        title: "Karar silinemedi",
        body: err instanceof Error ? err.message : String(err),
        tone: "danger",
      });
    }
  }

  return (
    <div className="ui-workspace-scroll">
      <div className="ui-workspace-container">
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))",
            gap: 16,
          }}
        >
          {/* Proje Karar Belleği */}
          <section className="ui-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div>
                <h3 style={{ fontSize: 15, fontWeight: 600 }}>Proje Karar Belleği</h3>
                <p className="small muted">
                  Seçili projede ajanların ve yöneticinin her görevde dikkate alacağı kalıcı kararlar.
                </p>
              </div>
              <StatusBadge tone="info">{decisions.length} karar</StatusBadge>
            </div>

            {projects.length === 0 ? (
              <EmptyState
                icon="🧭"
                title="Henüz proje yok"
                description="Stüdyo'da bir klasör seçtiğinizde veya proje oluşturduğunuzda karar belleği burada görünür."
              />
            ) : (
              <>
                <select
                  value={selectedProjectId}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                  aria-label="Proje seç"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.workspaceDir ? `— ${p.workspaceDir}` : ""}
                    </option>
                  ))}
                </select>

                <form onSubmit={handleAddDecision} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <input
                    type="text"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="Karar başlığı (örn: API doğrulama standardı)"
                  />
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      type="text"
                      value={newSummary}
                      onChange={(e) => setNewSummary(e.target.value)}
                      placeholder="Özet / kural detayı (isteğe bağlı)"
                    />
                    <button
                      type="submit"
                      className="ui-btn ui-btn--primary"
                      disabled={!newTitle.trim() || saving}
                    >
                      {saving ? "Ekleniyor..." : "Ekle"}
                    </button>
                  </div>
                </form>

                {decisions.length === 0 ? (
                  <EmptyState
                    icon="📝"
                    title="Bu projede kayıtlı karar yok"
                    description="Yukarıdaki alandan yeni mimari veya ürün kararları ekleyebilirsiniz."
                  />
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {decisions.map((d) => (
                      <div
                        key={d.id}
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          justifyContent: "space-between",
                          gap: 10,
                          padding: "10px 12px",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--surface-1)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 600 }}>{d.title}</div>
                          {d.summary && d.summary !== d.title && (
                            <div className="small muted" style={{ marginTop: 2 }}>
                              {d.summary}
                            </div>
                          )}
                          <div className="small muted" style={{ marginTop: 4 }}>
                            {new Date(d.createdAt).toLocaleString("tr-TR")}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="ui-btn ui-btn--danger ui-btn--sm"
                          onClick={() => setDeleteTarget(d)}
                        >
                          Sil
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>

          {/* Kısa Bellek */}
          <section className="ui-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div>
                <h3 style={{ fontSize: 15, fontWeight: 600 }}>Kısa Bellek Kayıtları</h3>
                <p className="small muted">
                  Önceki görev ve sohbet özetlerinden sonraki yanıtlara aktarılan bağlam belleği.
                </p>
              </div>
              <button
                type="button"
                className="ui-btn ui-btn--sm"
                onClick={() => void loadBase()}
              >
                <RefreshIcon size={14} />
                <span>Yenile</span>
              </button>
            </div>

            {memoryItems.length === 0 ? (
              <EmptyState
                icon="🧠"
                title="Henüz kısa bellek özeti yok"
                description="RAG destekli sohbet ve görevler tamamlandıkça özetler burada listelenir."
              />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 540, overflowY: "auto" }}>
                {memoryItems.map((item, idx) => (
                  <div
                    key={`${item.path}-${idx}`}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "var(--radius-sm)",
                      background: "var(--surface-1)",
                      border: "1px solid var(--border-subtle)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                    }}
                  >
                    <div className="small mono muted">{item.path}</div>
                    <div style={{ fontSize: 13, lineHeight: 1.5 }}>{item.snippet}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <ConfirmDialog
          open={Boolean(deleteTarget)}
          title="Proje kararını sil"
          message={`"${deleteTarget?.title ?? ""}" kararını silmek istediğinize emin misiniz?`}
          confirmLabel="Sil"
          danger
          onConfirm={() => void confirmDeleteDecision()}
          onCancel={() => setDeleteTarget(null)}
        />
      </div>
    </div>
  );
}
