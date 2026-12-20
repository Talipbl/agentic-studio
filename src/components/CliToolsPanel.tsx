import { useState } from "react";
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

const STATE_LABEL: Record<CliToolStatusState, string> = {
  ready: "Hazır",
  auth_required: "Giriş gerekli",
  missing: "Yok",
};

export function CliToolsPanel({ tools, onRefresh, onUseInChat }: Props) {
  const [refreshing, setRefreshing] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [expandedToolId, setExpandedToolId] = useState<string | null>(() => {
    const firstReady = tools.find((t) => t.state === "ready");
    return firstReady?.id ?? null;
  });
  const [modelFilter, setModelFilter] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setRefreshing(true);
    setError(null);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  async function handleSyncModels(toolId: string) {
    setSyncingId(toolId);
    setError(null);
    setNotice(null);
    try {
      const res = await syncCliToolModels(toolId);
      setExpandedToolId(toolId);
      await onRefresh();
      setNotice(`${toolId}: ${res.allModels.length} model senkronize edildi.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Modeller senkronize edilemedi.");
    } finally {
      setSyncingId(null);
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
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>Oturumlu araçlar (CLI-TOOLS)</h2>
          <p className="muted small">
            CLI oturumlarındaki modelleri senkronize edin ve ücretlendirme/bütçe kontrolü için her modelin kullanım iznini ayrı ayrı açıp kapatın.
          </p>
        </div>
        <button type="button" className="ghost" onClick={() => void refresh()} disabled={refreshing}>
          {refreshing ? "Kontrol ediliyor…" : "Durumu yenile"}
        </button>
      </div>

      {notice && (
        <div className="small" style={{ color: "#3fb950", marginBottom: 8 }}>
          {notice}
        </div>
      )}
      {error && (
        <div className="small" style={{ color: "#f85149", marginBottom: 8 }}>
          {error}
        </div>
      )}

      {tools.length === 0 ? (
        <p className="muted">Kayıtlı oturumlu araç bulunamadı.</p>
      ) : (
        <ul className="provider-list">
          {tools.map((tool) => {
            const allModels = tool.allModels ?? [];
            const enabledCount = allModels.filter((m) => m.enabled).length;
            const isExpanded = expandedToolId === tool.id;
            const filteredModels = allModels.filter((m) =>
              !modelFilter.trim()
                ? true
                : m.model.toLowerCase().includes(modelFilter.trim().toLowerCase()),
            );

            return (
              <li
                key={tool.id}
                className="cli-tool-item"
                style={{ flexDirection: "column", alignItems: "stretch", gap: 10 }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start" }}>
                  <div className="cli-tool-info">
                    <div className="cli-tool-title">
                      <strong>{tool.name}</strong>
                      <span className={`status-pill ${tool.state}`}>{STATE_LABEL[tool.state]}</span>
                      {tool.optional && <span className="badge-muted">İsteğe bağlı</span>}
                      {allModels.length > 0 && (
                        <span className="badge-muted">
                          {enabledCount} / {allModels.length} model izinli
                        </span>
                      )}
                    </div>
                    <div className="small muted">{tool.description}</div>
                    <div className="small muted">
                      Komut: <code>{tool.binary}</code>
                      {tool.binaryPath && <> · {tool.binaryPath}</>}
                    </div>
                    {tool.detail && <div className="small muted">{tool.detail}</div>}
                    {tool.state !== "ready" && (
                      <div className="small hint-line">{tool.loginHint}</div>
                    )}
                  </div>
                  <div className="row-actions" style={{ flexWrap: "wrap", justifyContent: "flex-end" }}>
                    {tool.state === "ready" && (
                      <>
                        <button
                          type="button"
                          className="ghost"
                          disabled={syncingId === tool.id}
                          onClick={() => void handleSyncModels(tool.id)}
                        >
                          {syncingId === tool.id ? "Senkronize ediliyor…" : "⟳ Modelleri Senkronize Et"}
                        </button>
                        {allModels.length > 0 && (
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => setExpandedToolId(isExpanded ? null : tool.id)}
                          >
                            {isExpanded ? "İzinleri Gizle ▲" : `Model İzinleri (${enabledCount}/${allModels.length}) ▼`}
                          </button>
                        )}
                        <button type="button" className="primary" onClick={() => onUseInChat(tool.id)}>
                          Sohbette kullan
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {tool.state === "ready" && isExpanded && allModels.length > 0 && (
                  <div
                    style={{
                      border: "1px solid var(--border)",
                      borderRadius: 8,
                      padding: 10,
                      background: "rgba(13, 17, 23, 0.55)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <input
                        type="text"
                        value={modelFilter}
                        onChange={(e) => setModelFilter(e.target.value)}
                        placeholder="Model ara..."
                        style={{ flex: 1, minWidth: 160 }}
                      />
                      <button
                        type="button"
                        className="ghost"
                        disabled={togglingKey === `${tool.id}:*`}
                        onClick={() => void handleBulkToggle(tool.id, true)}
                      >
                        Tümünü Aç
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        disabled={togglingKey === `${tool.id}:*`}
                        onClick={() => void handleBulkToggle(tool.id, false)}
                      >
                        Tümünü Kapat
                      </button>
                    </div>
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))",
                        gap: 6,
                        maxHeight: 240,
                        overflowY: "auto",
                      }}
                    >
                      {filteredModels.map((item) => {
                        const busy =
                          togglingKey === `${tool.id}:${item.model}` ||
                          togglingKey === `${tool.id}:*`;
                        return (
                          <label
                            key={item.model}
                            className="checkbox-row"
                            style={{
                              padding: "6px 8px",
                              borderRadius: 6,
                              border: "1px solid var(--border)",
                              background: item.enabled
                                ? "rgba(63, 185, 80, 0.08)"
                                : "rgba(248, 81, 73, 0.05)",
                              opacity: busy ? 0.6 : 1,
                              margin: 0,
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={item.enabled}
                              disabled={busy}
                              onChange={(e) =>
                                void handleToggleModel(tool.id, item.model, e.target.checked)
                              }
                            />
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              <strong style={{ fontSize: 12 }}>{item.model}</strong>
                              <small className="muted" style={{ display: "block", fontSize: 10 }}>
                                {item.enabled ? "Kullanıma açık" : "Kapalı (ücret/izin)"}
                              </small>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
