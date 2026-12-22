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
import { EmptyState, EnumBadge, MetricCard, RefreshIcon, StatusBadge, useToast } from "./ui";

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

type OpsPanelProps = {
  section?: "all" | "overview" | "traces";
};

export function OpsPanel({ section = "all" }: OpsPanelProps = {}) {
  const { pushToast } = useToast();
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
      pushToast({
        title: approved ? "Çalıştırma checkpoint'ten devam ettirildi" : "Çalıştırma reddedildi",
        tone: approved ? "success" : "info",
      });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Çalıştırma devam ettirilemedi.");
    } finally {
      setBusyRunId(null);
    }
  }

  return (
    <div className="ui-workspace-scroll">
      <div className="ui-workspace-container">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <div>
            <h3 style={{ fontSize: 16, fontWeight: 600 }}>
              {section === "traces"
                ? "Çalıştırma Geçmişi & OpenTelemetry İzleri"
                : "Operasyon ve Dayanıklılık Özeti"}
            </h3>
            <p className="small muted">
              Her 10 saniyede bir güncellenir; aktif çalıştırmalar, sidecar sağlığı ve OTel izleri.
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

        {(section === "all" || section === "overview") && summary && (
          <div className="ui-metric-grid">
            <MetricCard
              label="Aktif Çalıştırma"
              value={summary.activeRuns}
              sub={`${summary.queueDepth} kuyrukta`}
              tone={summary.activeRuns > 0 ? "info" : "neutral"}
            />
            <MetricCard
              label="Kesilen / Bekleyen"
              value={interrupted.length}
              sub="Checkpoint kurtarma"
              tone={interrupted.length > 0 ? "warning" : "success"}
            />
            <MetricCard
              label="RAG Sidecar"
              value={summary.sidecar.reachable ? "Hazır" : "Yedek"}
              sub={summary.sidecar.engine || "FTS5"}
              tone={summary.sidecar.reachable ? "success" : "warning"}
            />
            <MetricCard
              label="24s Hata Oranı"
              value={`${Math.round(summary.last24h.errorRate * 100)}%`}
              sub={`${summary.last24h.failedRuns}/${summary.last24h.totalRuns} çalıştırma`}
              tone={summary.last24h.errorRate > 0.2 ? "danger" : "success"}
            />
            <MetricCard
              label="Adım Gecikmesi"
              value={`${formatMs(summary.last24h.p50StepLatencyMs)}`}
              sub={`p95: ${formatMs(summary.last24h.p95StepLatencyMs)} · ${summary.last24h.totalSpans} span`}
            />
            {summary.otel && (
              <MetricCard
                label="OpenTelemetry"
                value={summary.otel.enabled ? "Aktif" : "Kapalı"}
                sub={
                  summary.otel.enabled
                    ? `${summary.otel.receiverMode === "external" ? "Harici" : "Yerleşik"} · ${summary.otel.exportedSpans} span`
                    : "MAR_OTEL_ENABLED=0"
                }
                tone={summary.otel.enabled ? "success" : "neutral"}
              />
            )}
          </div>
        )}

        {(section === "all" || section === "overview") && (
          <section className="ui-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h4 style={{ fontSize: 14, fontWeight: 600 }}>Kesilen Çalıştırmalar (Checkpoint Kurtarma)</h4>
              <StatusBadge tone={interrupted.length > 0 ? "warning" : "success"}>
                {interrupted.length} kayıt
              </StatusBadge>
            </div>
            {interrupted.length === 0 ? (
              <EmptyState
                icon="✓"
                title="Kesilen çalıştırma yok"
                description="Beklenmedik kapanma veya bekleyen checkpoint onayı olduğunda burada listelenir."
              />
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {interrupted.map((run) => (
                  <div
                    key={run.runId}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                      padding: "10px 12px",
                      borderRadius: "var(--radius-sm)",
                      background: "var(--status-warning-bg)",
                      border: "1px solid var(--status-warning-border)",
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 13.5 }}>{run.task || run.runId}</div>
                      <div className="small muted">
                        {run.pendingApproval
                          ? `Onay bekliyor: ${run.pendingApproval.summary}`
                          : "Yeniden başlatma nedeniyle kesildi · son checkpoint'ten devam edebilir"}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="ui-btn ui-btn--primary ui-btn--sm"
                        disabled={busyRunId === run.runId}
                        onClick={() => void handleResume(run.runId, true)}
                      >
                        Devam Et
                      </button>
                      {run.pendingApproval && (
                        <button
                          type="button"
                          className="ui-btn ui-btn--danger ui-btn--sm"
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
          </section>
        )}

        {(section === "all" || section === "traces") && (
          <>
            {/* Master-Detail: Son Çalıştırmalar + Seçili Çalıştırmanın DB Span Kayıtları */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(300px, 1fr) minmax(360px, 1.25fr)",
                gap: 16,
                alignItems: "start",
              }}
            >
              <section className="ui-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <h4 style={{ fontSize: 14, fontWeight: 600 }}>Son Çalıştırmalar</h4>
                  <StatusBadge tone="neutral">{summary?.recentRuns.length ?? 0}</StatusBadge>
                </div>
                {!summary || summary.recentRuns.length === 0 ? (
                  <EmptyState
                    icon="📜"
                    title="Kayıtlı çalıştırma yok"
                    description="Stüdyo orkestrasyon çalıştırmaları tamamlandıkça burada kalıcı olarak saklanır."
                  />
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 420, overflowY: "auto" }}>
                    {summary.recentRuns.map((run) => {
                      const active = selectedRunId === run.runId;
                      return (
                        <button
                          key={run.runId}
                          type="button"
                          onClick={() => void inspectRun(run.runId)}
                          style={{
                            textAlign: "left",
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 10,
                            padding: "9px 11px",
                            borderRadius: "var(--radius-sm)",
                            background: active ? "var(--accent-soft)" : "var(--surface-1)",
                            border: active
                              ? "1px solid var(--accent-border)"
                              : "1px solid var(--border-subtle)",
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div
                              style={{
                                fontWeight: 600,
                                fontSize: 13,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {run.task || run.runId}
                            </div>
                            <div className="small muted">
                              {run.startedAt}
                              {run.errorSummary ? ` · ${run.errorSummary}` : ""}
                            </div>
                          </div>
                          <EnumBadge value={run.status} dot />
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="ui-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <h4 style={{ fontSize: 14, fontWeight: 600 }}>
                    {selectedRunId
                      ? `Adım & Model İz Kayıtları · ${selectedRunId.slice(0, 8)}`
                      : "Adım & Model İz Kayıtları"}
                  </h4>
                  {selectedRunId && <StatusBadge tone="info">{spans.length} span</StatusBadge>}
                </div>

                {!selectedRunId ? (
                  <EmptyState
                    icon="🔍"
                    title="Çalıştırma seçin"
                    description="Soldaki listeden bir çalıştırmaya tıklayarak LLM, araç ve CLI span ayrıntılarını inceleyin."
                  />
                ) : spans.length === 0 ? (
                  <EmptyState
                    icon="○"
                    title="Span kaydı bulunamadı"
                    description="Bu çalıştırma için kalıcı span kaydı oluşmamış."
                  />
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 420, overflowY: "auto" }}>
                    {spans.map((span) => (
                      <div
                        key={span.id}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 10,
                          padding: "8px 10px",
                          borderRadius: "var(--radius-sm)",
                          background: "var(--surface-1)",
                          border: "1px solid var(--border-subtle)",
                          fontSize: 12.5,
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div>
                            <strong className="mono">[{span.kind}]</strong> {span.name}
                          </div>
                          <div className="small muted mono">
                            {span.provider ?? "yerel"}
                            {span.model ? `/${span.model}` : ""}
                            {span.tokensIn !== null || span.tokensOut !== null
                              ? ` · token ${span.tokensIn ?? 0}/${span.tokensOut ?? 0}`
                              : ""}
                          </div>
                          {span.error && <div className="small error">{span.error}</div>}
                        </div>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexShrink: 0 }}>
                          <span className="small mono muted">{formatMs(span.latencyMs)}</span>
                          <EnumBadge value={span.status} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>

            <OtelTraceViewer enabled={otelEnabled} traces={otelTraces} />
          </>
        )}
      </div>
    </div>
  );
}
