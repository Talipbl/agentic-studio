import { useMemo, useState } from "react";
import type { OtelTraceSummary } from "../api";

const KIND_COLOR: Record<string, string> = {
  server: "#a78bfa",
  client: "#38bdf8",
  internal: "#60a5fa",
  producer: "#34d399",
  consumer: "#34d399",
};

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString();
}

type OtelTraceViewerProps = {
  enabled: boolean;
  traces: OtelTraceSummary[];
};

export function OtelTraceViewer({ enabled, traces }: OtelTraceViewerProps) {
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);

  const trace = useMemo(
    () => traces.find((t) => t.traceId === selectedTraceId) ?? traces[0] ?? null,
    [traces, selectedTraceId],
  );
  const span = trace?.spans.find((s) => s.spanId === selectedSpanId) ?? null;
  const totalMs = trace && trace.durationMs > 0 ? trace.durationMs : 1;

  if (!enabled) {
    return (
      <div className="card" style={{ padding: 12 }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>OpenTelemetry İzleri</h3>
        <div className="small muted" style={{ marginTop: 6 }}>
          OpenTelemetry kapalı. Açmak için MAR_OTEL_ENABLED değişkenini kaldırın veya 1 yapın.
        </div>
      </div>
    );
  }

  return (
    <div className="card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
      <div>
        <h3 style={{ margin: 0, fontSize: 14 }}>OpenTelemetry İzleri</h3>
        <p className="small muted" style={{ margin: "4px 0 0" }}>
          Uygulamanın kendi span'ları, bellekte son {traces.length} iz. Yoklama istekleri izlenmez. Bir span'a tıklayarak
          özniteliklerini görebilirsiniz.
        </p>
      </div>

      {traces.length === 0 || !trace ? (
        <div className="small muted">Henüz iz yok. Bir sohbet veya orkestrasyon çalıştırın.</div>
      ) : (
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 200, overflowY: "auto" }}>
            {traces.map((item) => (
              <div
                key={item.traceId}
                onClick={() => {
                  setSelectedTraceId(item.traceId);
                  setSelectedSpanId(null);
                }}
                style={{
                  cursor: "pointer",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  padding: "6px 10px",
                  borderRadius: 8,
                  border:
                    item.traceId === trace.traceId
                      ? "1px solid rgba(96, 165, 250, 0.55)"
                      : "1px solid rgba(148, 163, 184, 0.16)",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {item.rootName}
                  </div>
                  <div className="small muted">
                    {formatTime(item.startedAt)} · {item.serviceName} · {item.spanCount} span
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexShrink: 0 }}>
                  {item.hasError && <span className="small" style={{ color: "#f87171", fontWeight: 600 }}>hata</span>}
                  <span className="small muted">{formatDuration(item.durationMs)}</span>
                </div>
              </div>
            ))}
          </div>

          <div className="small muted">
            İz {trace.traceId.slice(0, 8)} · toplam {formatDuration(trace.durationMs)}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {trace.spans.map((item) => {
              const left = Math.min((item.offsetMs / totalMs) * 100, 99.4);
              const width = Math.max((item.durationMs / totalMs) * 100, 0.6);
              const barColor = item.status === "error" ? "#f87171" : (KIND_COLOR[item.kind] ?? "#60a5fa");
              const isSelected = item.spanId === selectedSpanId;
              return (
                <div
                  key={item.spanId}
                  onClick={() => setSelectedSpanId(item.spanId)}
                  title={`${item.kind} · ${item.name}`}
                  className="small"
                  style={{
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "3px 6px",
                    borderRadius: 6,
                    background: isSelected ? "rgba(96, 165, 250, 0.12)" : "transparent",
                  }}
                >
                  <div
                    style={{
                      width: 300,
                      flexShrink: 0,
                      paddingLeft: item.depth * 14,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    <span className="muted">[{item.kind}]</span> {item.name}
                  </div>
                  <div
                    style={{
                      position: "relative",
                      flex: 1,
                      height: 12,
                      borderRadius: 3,
                      background: "rgba(148, 163, 184, 0.08)",
                    }}
                  >
                    <div
                      style={{
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        left: `${left}%`,
                        width: `${width}%`,
                        minWidth: 2,
                        borderRadius: 3,
                        background: barColor,
                      }}
                    />
                  </div>
                  <div className="muted" style={{ width: 70, textAlign: "right", flexShrink: 0 }}>
                    {formatDuration(item.durationMs)}
                  </div>
                </div>
              );
            })}
          </div>

          {span && <SpanDetails trace={trace} spanId={span.spanId} />}
        </>
      )}
    </div>
  );
}

function SpanDetails({ trace, spanId }: { trace: OtelTraceSummary; spanId: string }) {
  const span = trace.spans.find((s) => s.spanId === spanId);
  if (!span) return null;
  const attributeEntries = Object.entries(span.attributes);
  return (
    <div
      className="small"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 4,
        padding: 10,
        borderRadius: 8,
        background: "rgba(15, 23, 42, 0.35)",
        border: "1px solid rgba(148, 163, 184, 0.16)",
      }}
    >
      <div style={{ fontWeight: 600 }}>
        {span.name} <span className="muted">· {span.kind} · {span.serviceName}</span>
      </div>
      <div className="muted">
        span {span.spanId} · üst {span.parentSpanId ?? "yok (kök)"} · süre {formatDuration(span.durationMs)} · durum{" "}
        {span.status}
      </div>
      {span.statusMessage && <div style={{ color: "#fca5a5" }}>{span.statusMessage}</div>}
      {attributeEntries.length === 0 ? (
        <div className="muted">Öznitelik yok.</div>
      ) : (
        attributeEntries.map(([key, value]) => (
          <div key={key} style={{ display: "flex", gap: 8 }}>
            <span className="muted" style={{ width: 220, flexShrink: 0 }}>
              {key}
            </span>
            <span style={{ wordBreak: "break-all" }}>{String(value)}</span>
          </div>
        ))
      )}
    </div>
  );
}
