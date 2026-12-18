import { useState } from "react";
import type { CliToolStatus, CliToolStatusState } from "../api";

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

  async function refresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>Oturumlu araçlar</h2>
          <p className="muted small">
            API anahtarı yerine makinedeki resmi CLI oturumlarını kullanır.
          </p>
        </div>
        <button type="button" className="ghost" onClick={() => void refresh()} disabled={refreshing}>
          {refreshing ? "Kontrol ediliyor…" : "Durumu yenile"}
        </button>
      </div>

      {tools.length === 0 ? (
        <p className="muted">Kayıtlı oturumlu araç bulunamadı.</p>
      ) : (
        <ul className="provider-list">
          {tools.map((tool) => (
            <li key={tool.id} className="cli-tool-item">
              <div className="cli-tool-info">
                <div className="cli-tool-title">
                  <strong>{tool.name}</strong>
                  <span className={`status-pill ${tool.state}`}>{STATE_LABEL[tool.state]}</span>
                  {tool.optional && <span className="badge-muted">İsteğe bağlı</span>}
                </div>
                <div className="small muted">{tool.description}</div>
                <div className="small muted">
                  Komut: <code>{tool.binary}</code>
                  {tool.binaryPath && <> · {tool.binaryPath}</>}
                </div>
                {tool.detail && <div className="small muted">{tool.detail}</div>}
                {tool.models && tool.models.length > 0 && (
                  <div className="small muted">
                    Modeller: {tool.models.slice(0, 6).join(", ")}
                    {tool.models.length > 6 ? ` (+${tool.models.length - 6})` : ""}
                  </div>
                )}
                {tool.state !== "ready" && (
                  <div className="small hint-line">{tool.loginHint}</div>
                )}
              </div>
              <div className="row-actions">
                {tool.state === "ready" && (
                  <button type="button" className="primary" onClick={() => onUseInChat(tool.id)}>
                    Sohbette kullan
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
