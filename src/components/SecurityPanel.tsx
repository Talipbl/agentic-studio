import { useCallback, useEffect, useMemo, useState } from "react";
import {
  clearCommandLogs,
  fetchAppVersion,
  fetchCommandLogs,
  fetchSecurityPolicy,
  updateSandboxMode,
  type AppVersionResponse,
  type CommandAuditLog,
  type SandboxMode,
  type SecurityPolicyResponse,
} from "../api";
import { ConfirmDialog, EmptyState, EnumBadge, RefreshIcon, StatusBadge, useToast } from "./ui";

const SANDBOX_DESCRIPTIONS: Record<SandboxMode, string> = {
  workspace: "Çalışma klasörü dışına çıkışı ve yıkıcı sistem komutlarını engeller (önerilen).",
  strict: "Yalnızca güvenli geliştirici komutlarına (git, npm, node, python, dir, rg vb.) izin verir.",
  off: "Yalnızca kullanıcı onayı ile çalışır; komut filtresi kapalıdır.",
};

type SecurityPanelProps = {
  section?: "all" | "policy" | "audit";
  onOpenAgents?: () => void;
};

export function SecurityPanel({ section = "all", onOpenAgents }: SecurityPanelProps = {}) {
  const { pushToast } = useToast();
  const [policy, setPolicy] = useState<SecurityPolicyResponse | null>(null);
  const [logs, setLogs] = useState<CommandAuditLog[]>([]);
  const [appInfo, setAppInfo] = useState<AppVersionResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logSearch, setLogSearch] = useState("");
  const [logStatusFilter, setLogStatusFilter] = useState<string>("all");
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [pRes, lRes, vRes] = await Promise.all([
        fetchSecurityPolicy(),
        fetchCommandLogs(80),
        fetchAppVersion(),
      ]);
      setPolicy(pRes);
      setLogs(lRes.logs);
      setAppInfo(vRes);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Güvenlik verileri alınamadı.");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function changeSandbox(mode: SandboxMode) {
    try {
      await updateSandboxMode(mode);
      pushToast({ title: "Sandbox politikası güncellendi", tone: "success" });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sandbox modu güncellenemedi.");
    }
  }

  async function handleClearLogs() {
    setConfirmClearOpen(false);
    try {
      await clearCommandLogs();
      pushToast({ title: "Komut denetim günlüğü temizlendi", tone: "info" });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Günlük temizlenemedi.");
    }
  }

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return logs.filter((log) => {
      if (logStatusFilter !== "all" && log.status !== logStatusFilter) return false;
      if (!q) return true;
      return (
        log.command.toLowerCase().includes(q) ||
        log.toolName.toLowerCase().includes(q) ||
        (log.outputPreview ?? "").toLowerCase().includes(q)
      );
    });
  }, [logs, logSearch, logStatusFilter]);

  return (
    <div className={section === "audit" ? "ui-workspace-scroll" : undefined}>
      <div
        className={section === "audit" ? "ui-workspace-container" : undefined}
        style={{ display: "flex", flexDirection: "column", gap: 16 }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <div>
            <h3 style={{ fontSize: 16, fontWeight: 600 }}>
              {section === "audit" ? "Komut Denetim Günlüğü" : "Güvenlik & Sandbox Politikası"}
            </h3>
            <p className="small muted">
              {section === "audit"
                ? "Ajanların çalıştırdığı terminal ve dosya yazma işlemlerinin denetim kayıtları."
                : "Terminal çalıştırma sınırlarını ve ajanların araç yetkilerini yönetin."}
            </p>
          </div>
          <button type="button" className="ui-btn ui-btn--sm" onClick={() => void refresh()}>
            <RefreshIcon size={14} />
            <span>Yenile</span>
          </button>
        </div>

        {error && (
          <div className="banner" style={{ margin: 0 }}>
            <span className="error">{error}</span>
          </div>
        )}

        {/* Sandbox Policy */}
        {(section === "all" || section === "policy") && policy && (
          <section className="ui-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <h4 style={{ fontSize: 14, fontWeight: 600 }}>Komut Sandbox Modu</h4>
              <EnumBadge value={policy.sandboxMode} dot />
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {(["workspace", "strict", "off"] as SandboxMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`ui-btn ${policy.sandboxMode === mode ? "ui-btn--primary" : ""}`}
                  onClick={() => void changeSandbox(mode)}
                >
                  {mode === "workspace"
                    ? "Çalışma Klasörü"
                    : mode === "strict"
                      ? "Sıkı Sandbox"
                      : "Kapalı"}
                </button>
              ))}
            </div>
            <p className="small muted">{SANDBOX_DESCRIPTIONS[policy.sandboxMode]}</p>
          </section>
        )}

        {/* Agent Tool Permissions */}
        {(section === "all" || section === "policy") && policy && (
          <section className="ui-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <div>
                <h4 style={{ fontSize: 14, fontWeight: 600 }}>Ajan Araç İzinleri Özeti</h4>
                <p className="small muted">
                  Araç yetkileri Ekip & Ajanlar ekranından düzenlenebilir.
                </p>
              </div>
              {onOpenAgents && (
                <button type="button" className="ui-btn ui-btn--sm" onClick={onOpenAgents}>
                  Ajanları Düzenle →
                </button>
              )}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {policy.agents.map((agent) => (
                <div
                  key={agent.id}
                  style={{
                    padding: "8px 10px",
                    borderRadius: "var(--radius-sm)",
                    background: "var(--surface-1)",
                    border: "1px solid var(--border-subtle)",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <strong style={{ fontSize: 13 }}>{agent.name}</strong>{" "}
                    <span className="small muted">({agent.role})</span>
                  </div>
                  <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                    {agent.tools.length === 0 ? (
                      <span className="small muted">Araç yok</span>
                    ) : (
                      agent.tools.map((t) => {
                        const risky = t === "write_file" || t === "run_terminal";
                        return (
                          <StatusBadge key={t} tone={risky ? "warning" : "info"}>
                            {t}
                            {risky ? " (onay)" : ""}
                          </StatusBadge>
                        );
                      })
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Command Audit Log */}
        {(section === "all" || section === "audit") && (
          <section className="ui-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <h4 style={{ fontSize: 14, fontWeight: 600 }}>Denetim Kayıtları</h4>
                <StatusBadge tone="neutral">{filteredLogs.length}</StatusBadge>
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <input
                  type="text"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="Komut veya araç ara..."
                  style={{ width: 210 }}
                />
                <select
                  value={logStatusFilter}
                  onChange={(e) => setLogStatusFilter(e.target.value)}
                  style={{ width: 130 }}
                  aria-label="Durum filtresi"
                >
                  <option value="all">Tüm durumlar</option>
                  <option value="ok">Başarılı</option>
                  <option value="blocked">Engellendi</option>
                  <option value="denied">Reddedildi</option>
                  <option value="error">Hata</option>
                </select>
                {logs.length > 0 && (
                  <button
                    type="button"
                    className="ui-btn ui-btn--danger ui-btn--sm"
                    onClick={() => setConfirmClearOpen(true)}
                  >
                    Günlüğü Temizle
                  </button>
                )}
              </div>
            </div>

            {filteredLogs.length === 0 ? (
              <EmptyState
                icon="🛡️"
                title="Eşleşen komut kaydı yok"
                description="Terminal veya dosya yazma araçları çalıştırıldığında denetim kayıtları burada görünür."
              />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 480, overflowY: "auto" }}>
                {filteredLogs.map((log) => (
                  <div
                    key={log.id}
                    style={{
                      padding: "9px 11px",
                      borderRadius: "var(--radius-sm)",
                      background: "var(--surface-1)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <code className="mono" style={{ fontSize: 12 }}>
                        [{log.toolName}] {log.command}
                      </code>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                        <span className="small mono muted">{log.durationMs}ms</span>
                        <EnumBadge value={log.status} />
                      </div>
                    </div>
                    <div className="small muted" style={{ marginTop: 4 }}>
                      Sandbox: {log.sandboxMode} · {log.createdAt}
                    </div>
                    {log.outputPreview && (
                      <div className="small mono muted" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>
                        {log.outputPreview.slice(0, 200)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {section === "all" && appInfo && (
          <div className="ui-card small muted">
            <strong>Agentic Studio v{appInfo.version}</strong> · Kanal: {appInfo.updateChannel} · Node{" "}
            {appInfo.nodeVersion} · Python RAG: {appInfo.pythonRagAvailable ? "Hazır" : "Yedek"}
          </div>
        )}

        <ConfirmDialog
          open={confirmClearOpen}
          title="Komut günlüğünü temizle"
          message="Tüm komut denetim kayıtları kalıcı olarak silinecek. Devam etmek istiyor musunuz?"
          confirmLabel="Temizle"
          danger
          onConfirm={() => void handleClearLogs()}
          onCancel={() => setConfirmClearOpen(false)}
        />
      </div>
    </div>
  );
}
