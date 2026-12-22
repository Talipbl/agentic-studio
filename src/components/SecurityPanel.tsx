import { useCallback, useEffect, useState } from "react";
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

const SANDBOX_DESCRIPTIONS: Record<SandboxMode, string> = {
  workspace: "Çalışma klasörü dışına çıkışı ve yıkıcı sistem komutlarını engeller (önerilen).",
  strict: "Yalnızca güvenli geliştirici komutlarına (git, npm, node, python, dir, rg vb.) izin verir.",
  off: "Yalnızca kullanıcı onayı ile çalışır; komut filtresi kapalıdır.",
};

const STATUS_BADGE: Record<CommandAuditLog["status"], { label: string; color: string }> = {
  ok: { label: "Başarılı", color: "#34d399" },
  blocked: { label: "Engellendi", color: "#f87171" },
  denied: { label: "Reddedildi", color: "#fbbf24" },
  error: { label: "Hata", color: "#fb7185" },
};

export function SecurityPanel() {
  const [policy, setPolicy] = useState<SecurityPolicyResponse | null>(null);
  const [logs, setLogs] = useState<CommandAuditLog[]>([]);
  const [appInfo, setAppInfo] = useState<AppVersionResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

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
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sandbox modu güncellenemedi.");
    }
  }

  return (
    <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
        <div>
          <h2 style={{ margin: 0 }}>İzinler, Sandbox ve Komut Günlüğü</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>
            Ajan araç izinleri, riskli komut sandbox politikası ve çalıştırılan komutların denetim günlüğü.
          </p>
        </div>
        <button type="button" className="studio-btn" onClick={() => void refresh()}>
          Yenile
        </button>
      </div>

      {error && (
        <div
          className="small"
          style={{
            padding: "8px 12px",
            borderRadius: 8,
            background: "rgba(239, 68, 68, 0.14)",
            border: "1px solid rgba(239, 68, 68, 0.35)",
            color: "#fca5a5",
          }}
        >
          {error}
        </div>
      )}

      {/* Sandbox policy */}
      {policy && (
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            border: "1px solid var(--border, #2a2f3a)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <strong style={{ fontSize: 13 }}>Sandbox Politikası</strong>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {(["workspace", "strict", "off"] as SandboxMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                className={policy.sandboxMode === mode ? "studio-btn primary" : "studio-btn"}
                onClick={() => void changeSandbox(mode)}
              >
                {mode === "workspace" ? "Çalışma Klasörü" : mode === "strict" ? "Sıkı Sandbox" : "Kapalı"}
              </button>
            ))}
          </div>
          <div className="small muted">{SANDBOX_DESCRIPTIONS[policy.sandboxMode]}</div>
        </div>
      )}

      {/* Agent tool permissions */}
      {policy && (
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            border: "1px solid var(--border, #2a2f3a)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <strong style={{ fontSize: 13 }}>Ajan Araç İzinleri</strong>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {policy.agents.map((agent) => (
              <div
                key={agent.id}
                style={{
                  padding: "6px 10px",
                  borderRadius: 8,
                  background: "rgba(255,255,255,0.03)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <div>
                  <strong style={{ fontSize: 12 }}>{agent.name}</strong>{" "}
                  <span className="small muted">({agent.role})</span>
                </div>
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {agent.tools.length === 0 ? (
                    <span className="small muted">Araç yok</span>
                  ) : (
                    agent.tools.map((t) => {
                      const risky = t === "write_file" || t === "run_terminal";
                      return (
                        <span
                          key={t}
                          className="small"
                          style={{
                            padding: "2px 6px",
                            borderRadius: 6,
                            fontSize: 11,
                            background: risky ? "rgba(245, 158, 11, 0.16)" : "rgba(59, 130, 246, 0.14)",
                            border: risky
                              ? "1px solid rgba(245, 158, 11, 0.4)"
                              : "1px solid rgba(59, 130, 246, 0.3)",
                          }}
                        >
                          {t}
                          {risky ? " (onay)" : ""}
                        </span>
                      );
                    })
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Command audit log */}
      <div
        style={{
          padding: 12,
          borderRadius: 10,
          border: "1px solid var(--border, #2a2f3a)",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong style={{ fontSize: 13 }}>Komut Günlüğü ({logs.length})</strong>
          {logs.length > 0 && (
            <button
              type="button"
              className="studio-btn"
              style={{ fontSize: 11, padding: "3px 8px" }}
              onClick={() => void clearCommandLogs().then(refresh)}
            >
              Günlüğü Temizle
            </button>
          )}
        </div>
        {logs.length === 0 ? (
          <p className="small muted" style={{ margin: 0 }}>
            Henüz kayıtlı terminal veya dosya yazma komutu yok.
          </p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 280, overflowY: "auto" }}>
            {logs.map((log) => {
              const badge = STATUS_BADGE[log.status];
              return (
                <div
                  key={log.id}
                  style={{
                    padding: "8px 10px",
                    borderRadius: 8,
                    background: "rgba(255,255,255,0.03)",
                    border: "1px solid rgba(255,255,255,0.07)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <code style={{ fontSize: 12 }}>
                      [{log.toolName}] {log.command}
                    </code>
                    <span className="small" style={{ color: badge.color, fontWeight: 600 }}>
                      {badge.label} · {log.durationMs}ms
                    </span>
                  </div>
                  <div className="small muted" style={{ marginTop: 4 }}>
                    Sandbox: {log.sandboxMode} · {log.createdAt}
                  </div>
                  {log.outputPreview && (
                    <div className="small muted" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>
                      {log.outputPreview.slice(0, 200)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* App Version & Packaging */}
      {appInfo && (
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            border: "1px solid var(--border, #2a2f3a)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <div className="small">
            <strong>Agentic Studio v{appInfo.version}</strong> · Kanal: {appInfo.updateChannel} · Node{" "}
            {appInfo.nodeVersion} · Python RAG: {appInfo.pythonRagAvailable ? "Hazır" : "İsteğe bağlı (kapalı)"}
          </div>
          <div className="small muted">Kurulum paketi: <code>npm run tauri:build</code></div>
        </div>
      )}
    </div>
  );
}
