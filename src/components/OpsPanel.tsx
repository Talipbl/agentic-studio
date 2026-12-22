import { useCallback, useEffect, useState } from "react";
import {
  fetchInterruptedRuns,
  fetchOpsSummary,
  fetchOtelTraces,
  fetchRunSpans,
  resumeInterruptedRun,
  type InterruptedRunView,
  type OpsSummaryResponse,
  type OtelTraceSummary,
  type RunSpanRecord,
} from "../api";
import { OtelTraceViewer } from "./OtelTraceViewer";

const STATUS_COLOR: Record<string, string> = {
  completed: "#34d399",
  ok: "#34d399",
  running: "#60a5fa",
  interrupted: "#fbbf24",
  stopped: "#94a3b8",
  failed: "#f87171",
  error: "#f87171",
};

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function OpsPanel() {
  const [summary, setSummary] = useState<OpsSummaryResponse | null>(null);
  const [interrupted, setInterrupted] = useState<InterruptedRunView[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [spans, setSpans] = useState<RunSpanRecord[]>([]);
  const [busyRunId, setBusyRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [otelTraces, setOtelTraces] = useState<OtelTraceSummary[]>([]);
  const [otelEnabled, setOtelEnabled] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const [sRes, iRes, tRes] = await Promise.all([
        fetchOpsSummary(),
        fetchInterruptedRuns(),
        fetchOtelTraces(30),
      ]);
      setSummary(sRes);
      setInterrupted(iRes.runs);
      setOtelTraces(tRes.traces);
      setOtelEnabled(tRes.enabled);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Operasyon verileri alınamadı.");
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      void refresh();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function inspectRun(runId: string) {
    setSelectedRunId(runId);
    try {
      const res = await fetchRunSpans(runId);
      setSpans(res.spans);
    } catch (err) {
      setError(err instanceof Error ? err.message : "İz kayıtları alınamadı.");
    }
  }

  async function handleResume(runId: string, approved: boolean) {
    setBusyRunId(runId);
    try {
      await resumeInterruptedRun(runId, approved);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Çalıştırma devam ettirilemedi.");
    } finally {
      setBusyRunId(null);
    }
  }

  return (
    <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
        <div>
          <h2 style={{ margin: 0 }}>Operasyon, İzleme ve Kurtarma</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>
            Canlı çalıştırmalar, son 24 saat hata/gecikme metrikleri, kesilen işlerin checkpoint kurtarması ve iz kayıtları.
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

      {summary && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
            gap: 10,
          }}
        >
          <div className="card" style={{ padding: 12 }}>
            <div className="small muted">Aktif Çalıştırma</div>
            <div style={{ fontSize: 22, fontWeight: 700 }}>{summary.activeRuns}</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="small muted">Kesilen / Bekleyen</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: summary.interruptedCount > 0 ? "#fbbf24" : undefined }}>
              {summary.interruptedCount}
            </div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="small muted">RAG Yan Servis</div>
            <div
              style={{
                fontSize: 16,
                fontWeight: 700,
                color: summary.sidecar.reachable ? "#34d399" : "#fbbf24",
              }}
            >
              {summary.sidecar.reachable ? "Hazır" : "Yedek (FTS5)"}
            </div>
            <div className="small muted">{summary.sidecar.engine}</div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="small muted">24s Hata Oranı</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: summary.last24h.errorRate > 0 ? "#f87171" : "#34d399" }}>
              %{summary.last24h.errorRate}
            </div>
            <div className="small muted">
              {summary.last24h.failedRuns}/{summary.last24h.totalRuns} iş
            </div>
          </div>
          <div className="card" style={{ padding: 12 }}>
            <div className="small muted">Adım Süresi (p50 / p95)</div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>
              {formatMs(summary.last24h.p50StepLatencyMs)} / {formatMs(summary.last24h.p95StepLatencyMs)}
            </div>
            <div className="small muted">{summary.last24h.totalSpans} iz kaydı</div>
          </div>
          {summary.otel && (
            <div className="card" style={{ padding: 12 }}>
              <div className="small muted">OpenTelemetry (OTLP)</div>
              <div
                style={{
                  fontSize: 16,
                  fontWeight: 700,
                  color: summary.otel.enabled ? "#34d399" : "#94a3b8",
                }}
              >
                {summary.otel.enabled ? "Aktif" : "Kapalı"}
              </div>
              <div className="small muted" title={summary.otel.endpoint}>
                {summary.otel.enabled
                  ? `${summary.otel.receiverMode === "external" ? "Harici" : "Yerleşik"} · ${summary.otel.exportedSpans} span`
                  : "MAR_OTEL_ENABLED=0 ile kapalı"}
              </div>
            </div>
          )}
        </div>
      )}

      {interrupted.length > 0 && (
        <div className="card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 14 }}>Kesilen Çalıştırmalar (Checkpoint Kurtarma)</h3>
          {interrupted.map((run) => (
            <div
              key={run.runId}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 10,
                padding: "8px 10px",
                borderRadius: 8,
                background: "rgba(251, 191, 36, 0.08)",
                border: "1px solid rgba(251, 191, 36, 0.25)",
              }}
            >
              <div>
                <div style={{ fontWeight: 600 }}>{run.task || run.runId}</div>
                <div className="small muted">
                  {run.pendingApproval
                    ? `Onay bekliyor: ${run.pendingApproval.summary}`
                    : "Yeniden başlatma nedeniyle kesildi · son checkpoint'ten devam edebilir"}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="studio-btn"
                  disabled={busyRunId === run.runId}
                  onClick={() => void handleResume(run.runId, true)}
                >
                  Devam Et
                </button>
                {run.pendingApproval && (
                  <button
                    type="button"
                    className="studio-btn"
                    disabled={busyRunId === run.runId}
                    onClick={() => void handleResume(run.runId, false)}
                  >
                    Reddet
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>Son Çalıştırmalar (Kalıcı Geçmiş)</h3>
        {!summary || summary.recentRuns.length === 0 ? (
          <div className="small muted">Henüz kayıtlı orkestrasyon çalıştırması yok.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {summary.recentRuns.map((run) => (
              <div
                key={run.runId}
                onClick={() => void inspectRun(run.runId)}
                style={{
                  cursor: "pointer",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  padding: "8px 10px",
                  borderRadius: 8,
                  border:
                    selectedRunId === run.runId
                      ? "1px solid rgba(96, 165, 250, 0.55)"
                      : "1px solid rgba(148, 163, 184, 0.16)",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {run.task || run.runId}
                  </div>
                  <div className="small muted">
                    {run.startedAt} {run.errorSummary ? `· ${run.errorSummary}` : ""}
                  </div>
                </div>
                <span
                  className="small"
                  style={{
                    fontWeight: 600,
                    color: STATUS_COLOR[run.status] ?? "#cbd5e1",
                  }}
                >
                  {run.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <OtelTraceViewer enabled={otelEnabled} traces={otelTraces} />

      {selectedRunId && (
        <div className="card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 14 }}>İz Kayıtları · {selectedRunId.slice(0, 8)}</h3>
          {spans.length === 0 ? (
            <div className="small muted">Bu çalıştırma için span kaydı bulunamadı.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {spans.map((span) => (
                <div
                  key={span.id}
                  className="small"
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    padding: "6px 8px",
                    borderRadius: 6,
                    background: "rgba(15, 23, 42, 0.35)",
                  }}
                >
                  <div>
                    <strong>[{span.kind}]</strong> {span.name}{" "}
                    <span className="muted">
                      {span.provider ? `· ${span.provider}` : ""}
                      {span.model ? `/${span.model}` : ""}
                      {span.tokensIn !== null || span.tokensOut !== null
                        ? ` · token ${span.tokensIn ?? 0}/${span.tokensOut ?? 0}`
                        : ""}
                    </span>
                    {span.error && <div style={{ color: "#fca5a5" }}>{span.error}</div>}
                  </div>
                  <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <span className="muted">{formatMs(span.latencyMs)}</span>
                    <span style={{ color: STATUS_COLOR[span.status] ?? "#cbd5e1", fontWeight: 600 }}>
                      {span.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
