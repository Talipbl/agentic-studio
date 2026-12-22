import { useEffect, useMemo, useState } from "react";
import { RefreshIcon } from "./ui";
import {
  setAllCliToolModelsEnabled,
  setCliToolModelEnabled,
  syncCliToolModels,
  type CliToolStatus,
  type CliToolStatusState,
} from "../api";

type Props = {
  tools: CliToolStatus[];
  onRefresh: () => Promise<void>;
  onUseInChat: (toolId: string) => void;
};

type StateFilter = "all" | CliToolStatusState;
type ModelStateFilter = "all" | "enabled" | "disabled";

const STATE_LABEL: Record<CliToolStatusState, string> = {
  ready: "Hazır",
  auth_required: "Giriş gerekli",
  missing: "Kurulu değil",
};

export function CliToolsPanel({ tools, onRefresh, onUseInChat }: Props) {
  const [refreshing, setRefreshing] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [expandedToolId, setExpandedToolId] = useState<string | null>(() => {
    const firstReady = tools.find((t) => t.state === "ready");
    return firstReady?.id ?? null;
  });
  const [modelFilters, setModelFilters] = useState<Record<string, string>>({});
  const [modelStateFilters, setModelStateFilters] = useState<Record<string, ModelStateFilter>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const counts = useMemo(() => {
    let ready = 0;
    let authRequired = 0;
    let missing = 0;
    let totalEnabledModels = 0;
    for (const t of tools) {
      if (t.state === "ready") {
        ready += 1;
        totalEnabledModels += (t.allModels ?? []).filter((m) => m.enabled).length;
      } else if (t.state === "auth_required") {
        authRequired += 1;
      } else {
        missing += 1;
      }
    }
    return { ready, authRequired, missing, totalEnabledModels };
  }, [tools]);

  const visibleTools = useMemo(() => {
    if (stateFilter === "all") return tools;
    return tools.filter((t) => t.state === stateFilter);
  }, [tools, stateFilter]);

  async function refresh() {
    setRefreshing(true);
    setError(null);
    try {
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "CLI araç durumu yenilenemedi.");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleSyncModels(tool: CliToolStatus) {
    setSyncingId(tool.id);
    setError(null);
    setNotice(null);
    try {
      const res = await syncCliToolModels(tool.id);
      setExpandedToolId(tool.id);
      await onRefresh();
      setNotice(`${tool.name}: ${res.allModels.length} model senkronize edildi.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Modeller senkronize edilemedi.");
    } finally {
      setSyncingId(null);
    }
  }

  async function handleSyncAllReady() {
    const readyTools = tools.filter((t) => t.state === "ready");
    if (readyTools.length === 0 || syncingAll) return;
    setSyncingAll(true);
    setError(null);
    setNotice(null);
    let totalSynced = 0;
    try {
      for (const tool of readyTools) {
        const res = await syncCliToolModels(tool.id);
        totalSynced += res.allModels.length;
      }
      await onRefresh();
      setNotice(`${readyTools.length} araçtan toplam ${totalSynced} model senkronize edildi.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Toplu senkronizasyon başarısız oldu.");
    } finally {
      setSyncingAll(false);
    }
  }

  async function handleToggleModel(toolId: string, model: string, enabled: boolean) {
    const key = `${toolId}:${model}`;
    setTogglingKey(key);
    setError(null);
    try {
      await setCliToolModelEnabled(toolId, model, enabled);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Model izni güncellenemedi.");
    } finally {
      setTogglingKey(null);
    }
  }

  async function handleBulkToggle(toolId: string, enabled: boolean) {
    setTogglingKey(`${toolId}:*`);
    setError(null);
    try {
      await setAllCliToolModelsEnabled(toolId, enabled);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Toplu model izni güncellenemedi.");
    } finally {
      setTogglingKey(null);
    }
  }

  return (
    <section className="cli-page">
      <div className="cli-page-head">
        <div className="cli-head-info">
          <div className="cli-head-title-row">
            <h2>Oturumlu Araçlar (CLI-TOOLS)</h2>
            <span className="agents-count-pill">
              {counts.ready}/{tools.length} hazır
            </span>
            {counts.totalEnabledModels > 0 && (
              <span className="agents-count-pill">{counts.totalEnabledModels} aktif model</span>
            )}
          </div>
          <p className="muted small">
            Kurulu CLI araçlarını takip edin, oturum modellerini senkronize edin ve maliyet/yetki kontrolü için her modelin kullanım iznini ayrı ayrı yönetin.
          </p>
        </div>

        <div className="cli-head-actions">
          {counts.ready > 0 && (
            <button
              type="button"
              className="studio-btn"
              disabled={syncingAll || Boolean(syncingId)}
              onClick={() => void handleSyncAllReady()}
            >
              <RefreshIcon className={syncingAll ? "ui-icon-spin" : undefined} />
              <span>{syncingAll ? "Senkronize ediliyor…" : "Tümünü Senkronize Et"}</span>
            </button>
          )}
          <button
            type="button"
            className="studio-btn primary"
            onClick={() => void refresh()}
            disabled={refreshing}
          >
            {refreshing ? "Kontrol ediliyor…" : "Durumu Yenile"}
          </button>
        </div>
      </div>

      <div className="cli-filter-strip" role="tablist" aria-label="CLI araç durum filtresi">
        <button
          type="button"
          role="tab"
          aria-selected={stateFilter === "all"}
          className={stateFilter === "all" ? "cli-filter-pill active" : "cli-filter-pill"}
          onClick={() => setStateFilter("all")}
        >
          Tümü ({tools.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={stateFilter === "ready"}
          className={stateFilter === "ready" ? "cli-filter-pill active" : "cli-filter-pill"}
          onClick={() => setStateFilter("ready")}
        >
          Hazır ({counts.ready})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={stateFilter === "auth_required"}
          className={stateFilter === "auth_required" ? "cli-filter-pill active" : "cli-filter-pill"}
          onClick={() => setStateFilter("auth_required")}
        >
          Giriş Gerekli ({counts.authRequired})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={stateFilter === "missing"}
          className={stateFilter === "missing" ? "cli-filter-pill active" : "cli-filter-pill"}
          onClick={() => setStateFilter("missing")}
        >
          Kurulu Değil ({counts.missing})
        </button>
      </div>

      {notice && (
        <div className="agents-notice-banner" role="status">
          <span>✓ {notice}</span>
          <button type="button" className="icon-btn" onClick={() => setNotice(null)} title="Kapat">
            ×
          </button>
        </div>
      )}
      {error && (
        <div className="agents-error-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="icon-btn" onClick={() => setError(null)} title="Kapat">
            ×
          </button>
        </div>
      )}

      {visibleTools.length === 0 ? (
        <div className="agents-empty-state">
          <div className="agents-empty-title">
            {tools.length === 0
              ? "Kayıtlı oturumlu araç bulunamadı"
              : "Bu durumda listelenecek CLI aracı yok"}
          </div>
          <p className="muted small">
            Farklı bir durum sekmesi seçebilir veya sistemdeki CLI kurulumlarını yeniden tarayabilirsiniz.
          </p>
          {stateFilter !== "all" && (
            <button type="button" className="studio-btn" onClick={() => setStateFilter("all")}>
              Tüm Araçları Göster
            </button>
          )}
        </div>
      ) : (
        <div className="cli-card-list">
          {visibleTools.map((tool) => {
            const allModels = tool.allModels ?? [];
            const enabledCount = allModels.filter((m) => m.enabled).length;
            const disabledCount = allModels.length - enabledCount;
            const isExpanded = expandedToolId === tool.id;
            const query = (modelFilters[tool.id] ?? "").trim().toLowerCase();
            const mFilter = modelStateFilters[tool.id] ?? "all";
            const filteredModels = allModels.filter((m) => {
              if (mFilter === "enabled" && !m.enabled) return false;
              if (mFilter === "disabled" && m.enabled) return false;
              if (!query) return true;
              return m.model.toLowerCase().includes(query);
            });
            const isSyncing = syncingId === tool.id || syncingAll;
            const isBulkBusy = togglingKey === `${tool.id}:*`;

            return (
              <article key={tool.id} className={`cli-card state-${tool.state}`}>
                <div className="cli-card-top">
                  <div className="cli-card-main">
                    <div className="cli-card-title-row">
                      <strong className="cli-card-name">{tool.name}</strong>
                      <span className={`status-pill ${tool.state}`}>{STATE_LABEL[tool.state]}</span>
                      {tool.optional && <span className="agent-badge">İsteğe bağlı</span>}
                      {allModels.length > 0 && (
                        <span className="agent-badge">
                          {enabledCount} / {allModels.length} model açık
                        </span>
                      )}
                    </div>

                    <p className="cli-card-desc">{tool.description}</p>

                    <div className="cli-meta-grid">
                      <div className="cli-meta-item">
                        <span className="cli-meta-label">Komut</span>
                        <code className="cli-code-pill">{tool.binary}</code>
                      </div>
                      {tool.binaryPath && (
                        <div className="cli-meta-item cli-meta-path">
                          <span className="cli-meta-label">Yol</span>
                          <span className="cli-meta-value" title={tool.binaryPath}>
                            {tool.binaryPath}
                          </span>
                        </div>
                      )}
                    </div>

                    {tool.detail && <div className="cli-card-detail">{tool.detail}</div>}

                    {tool.state !== "ready" && tool.loginHint && (
                      <div className="cli-hint-box">
                        <span className="cli-hint-icon">ℹ</span>
                        <span>{tool.loginHint}</span>
                      </div>
                    )}
                  </div>

                  {tool.state === "ready" && (
                    <div className="cli-card-actions">
                      <button
                        type="button"
                        className="studio-btn"
                        disabled={isSyncing}
                        onClick={() => void handleSyncModels(tool)}
                      >
                        <RefreshIcon className={isSyncing ? "ui-icon-spin" : undefined} />
                        <span>{isSyncing ? "Senkronize ediliyor…" : "Modelleri Senkronize Et"}</span>
                      </button>
                      {allModels.length > 0 && (
                        <button
                          type="button"
                          className={isExpanded ? "studio-btn active" : "studio-btn"}
                          onClick={() => setExpandedToolId(isExpanded ? null : tool.id)}
                        >
                          {isExpanded
                            ? "Model İzinlerini Gizle ▲"
                            : `Model İzinleri (${enabledCount}/${allModels.length}) ▼`}
                        </button>
                      )}
                      <button
                        type="button"
                        className="studio-btn primary"
                        onClick={() => onUseInChat(tool.id)}
                      >
                        Sohbette Kullan
                      </button>
                    </div>
                  )}
                </div>

                {tool.state === "ready" && isExpanded && allModels.length > 0 && (
                  <div className="cli-models-panel">
                    <div className="cli-models-toolbar">
                      <div className="cli-model-search-wrap">
                        <input
                          type="text"
                          className="agents-search-input"
                          value={modelFilters[tool.id] ?? ""}
                          onChange={(e) =>
                            setModelFilters((prev) => ({ ...prev, [tool.id]: e.target.value }))
                          }
                          placeholder="Model ara..."
                        />
                        {modelFilters[tool.id] && (
                          <button
                            type="button"
                            className="task-search-clear"
                            title="Aramayı temizle"
                            onClick={() =>
                              setModelFilters((prev) => ({ ...prev, [tool.id]: "" }))
                            }
                          >
                            ×
                          </button>
                        )}
                      </div>

                      <div className="cli-model-state-tabs">
                        <button
                          type="button"
                          className={mFilter === "all" ? "cli-mini-tab active" : "cli-mini-tab"}
                          onClick={() =>
                            setModelStateFilters((prev) => ({ ...prev, [tool.id]: "all" }))
                          }
                        >
                          Tümü ({allModels.length})
                        </button>
                        <button
                          type="button"
                          className={mFilter === "enabled" ? "cli-mini-tab active" : "cli-mini-tab"}
                          onClick={() =>
                            setModelStateFilters((prev) => ({ ...prev, [tool.id]: "enabled" }))
                          }
                        >
                          Açık ({enabledCount})
                        </button>
                        <button
                          type="button"
                          className={mFilter === "disabled" ? "cli-mini-tab active" : "cli-mini-tab"}
                          onClick={() =>
                            setModelStateFilters((prev) => ({ ...prev, [tool.id]: "disabled" }))
                          }
                        >
                          Kapalı ({disabledCount})
                        </button>
                      </div>

                      <div className="cli-models-bulk">
                        <button
                          type="button"
                          className="studio-btn"
                          disabled={isBulkBusy || enabledCount === allModels.length}
                          onClick={() => void handleBulkToggle(tool.id, true)}
                        >
                          Tümünü Aç
                        </button>
                        <button
                          type="button"
                          className="studio-btn"
                          disabled={isBulkBusy || enabledCount === 0}
                          onClick={() => void handleBulkToggle(tool.id, false)}
                        >
                          Tümünü Kapat
                        </button>
                      </div>
                    </div>

                    {filteredModels.length === 0 ? (
                      <div className="cli-models-empty">
                        Filtreye uyan model bulunamadı.
                      </div>
                    ) : (
                      <div className="cli-models-grid">
                        {filteredModels.map((item) => {
                          const busy =
                            togglingKey === `${tool.id}:${item.model}` || isBulkBusy;
                          return (
                            <label
                              key={item.model}
                              className={`cli-model-card${item.enabled ? " enabled" : " disabled"}${busy ? " busy" : ""}`}
                              title={item.model}
                            >
                              <input
                                type="checkbox"
                                checked={item.enabled}
                                disabled={busy}
                                onChange={(e) =>
                                  void handleToggleModel(tool.id, item.model, e.target.checked)
                                }
                              />
                              <div className="cli-model-text">
                                <strong className="cli-model-name">{item.model}</strong>
                                <span className="cli-model-status">
                                  {item.enabled ? "Kullanıma açık" : "Kapalı (ücret/izin)"}
                                </span>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
