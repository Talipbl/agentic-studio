// Uygulama içi iz deposu: tamamlanan OpenTelemetry span'larını bellekte tutar.
// Dışa aktarım hedefi (yerleşik alıcı veya harici araç) ne olursa olsun
// izler uygulama içinde (Operasyon paneli) görüntülenebilir.

const MAX_STORED_SPANS = 1000;
const MAX_ATTRIBUTES = 40;
const MAX_ATTRIBUTE_LENGTH = 500;
const SPAN_KIND_NAMES = ["internal", "server", "client", "producer", "consumer"] as const;

type HrTimeLike = [number, number];

// OpenTelemetry ReadableSpan ile yapısal olarak uyumlu minimal görünüm.
export type FinishedSpanLike = {
  name: string;
  kind: number;
  spanContext(): { traceId: string; spanId: string };
  parentSpanContext?: { spanId: string } | undefined;
  startTime: HrTimeLike;
  duration: HrTimeLike;
  attributes: Record<string, unknown>;
  status: { code: number; message?: string };
  resource: { attributes: Record<string, unknown> };
};

export type StoredSpan = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  serviceName: string;
  status: "unset" | "ok" | "error";
  statusMessage: string | null;
  startMs: number;
  durationMs: number;
  attributes: Record<string, string | number | boolean>;
};

export type TraceSpanView = {
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  serviceName: string;
  status: "unset" | "ok" | "error";
  statusMessage: string | null;
  depth: number;
  offsetMs: number;
  durationMs: number;
  attributes: Record<string, string | number | boolean>;
};

export type TraceSummary = {
  traceId: string;
  rootName: string;
  serviceName: string;
  startedAt: string;
  startMs: number;
  durationMs: number;
  spanCount: number;
  hasError: boolean;
  spans: TraceSpanView[];
};

let storedSpans: StoredSpan[] = [];

function hrTimeToMs(time: HrTimeLike): number {
  return time[0] * 1000 + time[1] / 1_000_000;
}

function flattenAttributes(attrs: Record<string, unknown>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  let count = 0;
  for (const [key, value] of Object.entries(attrs)) {
    if (count >= MAX_ATTRIBUTES) break;
    if (value === undefined || value === null) continue;
    if (typeof value === "string") {
      out[key] = value.length > MAX_ATTRIBUTE_LENGTH ? `${value.slice(0, MAX_ATTRIBUTE_LENGTH)}…` : value;
    } else if (typeof value === "number" || typeof value === "boolean") {
      out[key] = value;
    } else {
      out[key] = JSON.stringify(value).slice(0, MAX_ATTRIBUTE_LENGTH);
    }
    count += 1;
  }
  return out;
}

export function toStoredSpan(span: FinishedSpanLike): StoredSpan {
  const ctx = span.spanContext();
  const statusCode = span.status.code;
  const status: StoredSpan["status"] = statusCode === 2 ? "error" : statusCode === 1 ? "ok" : "unset";
  const serviceAttr = span.resource.attributes["service.name"];
  return {
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    parentSpanId: span.parentSpanContext?.spanId ?? null,
    name: span.name,
    kind: SPAN_KIND_NAMES[span.kind] ?? "internal",
    serviceName: typeof serviceAttr === "string" ? serviceAttr : "unknown",
    status,
    statusMessage: span.status.message ?? null,
    startMs: hrTimeToMs(span.startTime),
    durationMs: hrTimeToMs(span.duration),
    attributes: flattenAttributes(span.attributes),
  };
}

/**
 * Saf fonksiyon: span listesini trace'lere gruplar, ağaç sırasına dizer
 * ve her span için derinlik ile başlangıca göre ofset hesaplar.
 */
export function buildTraceSummaries(spans: StoredSpan[], limit = 30): TraceSummary[] {
  const byTrace = new Map<string, StoredSpan[]>();
  for (const span of spans) {
    const bucket = byTrace.get(span.traceId);
    if (bucket) bucket.push(span);
    else byTrace.set(span.traceId, [span]);
  }

  const traces: TraceSummary[] = [];
  for (const [traceId, list] of byTrace) {
    const ids = new Set(list.map((s) => s.spanId));
    const children = new Map<string, StoredSpan[]>();
    const roots: StoredSpan[] = [];
    for (const span of list) {
      if (span.parentSpanId && ids.has(span.parentSpanId)) {
        const bucket = children.get(span.parentSpanId);
        if (bucket) bucket.push(span);
        else children.set(span.parentSpanId, [span]);
      } else {
        roots.push(span);
      }
    }
    const byStart = (a: StoredSpan, b: StoredSpan) => a.startMs - b.startMs;
    roots.sort(byStart);
    for (const bucket of children.values()) bucket.sort(byStart);

    const traceStart = Math.min(...list.map((s) => s.startMs));
    const traceEnd = Math.max(...list.map((s) => s.startMs + s.durationMs));
    const ordered: TraceSpanView[] = [];
    const visited = new Set<string>();

    const visit = (span: StoredSpan, depth: number) => {
      if (visited.has(span.spanId)) return;
      visited.add(span.spanId);
      ordered.push({
        spanId: span.spanId,
        parentSpanId: span.parentSpanId,
        name: span.name,
        kind: span.kind,
        serviceName: span.serviceName,
        status: span.status,
        statusMessage: span.statusMessage,
        depth,
        offsetMs: Math.max(0, round2(span.startMs - traceStart)),
        durationMs: round2(span.durationMs),
        attributes: span.attributes,
      });
      for (const child of children.get(span.spanId) ?? []) visit(child, depth + 1);
    };
    roots.forEach((root) => visit(root, 0));

    const primaryRoot = roots[0] ?? list[0];
    traces.push({
      traceId,
      rootName: primaryRoot.name,
      serviceName: primaryRoot.serviceName,
      startedAt: new Date(traceStart).toISOString(),
      startMs: traceStart,
      durationMs: round2(traceEnd - traceStart),
      spanCount: list.length,
      hasError: list.some((s) => s.status === "error"),
      spans: ordered,
    });
  }

  traces.sort((a, b) => b.startMs - a.startMs);
  return traces.slice(0, Math.max(1, limit));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Tamamlanan span'ları depoya ekler; kapasite aşılırsa en eskiler atılır. */
export function recordFinishedSpan(span: FinishedSpanLike): void {
  storedSpans.push(toStoredSpan(span));
  if (storedSpans.length > MAX_STORED_SPANS) {
    storedSpans.splice(0, storedSpans.length - MAX_STORED_SPANS);
  }
}

export function listOtelTraces(limit = 30): TraceSummary[] {
  return buildTraceSummaries(storedSpans, limit);
}

export function getStoredSpanCount(): number {
  return storedSpans.length;
}

export function clearOtelTraceStoreForTest(): void {
  storedSpans = [];
}

/** OpenTelemetry TracerProvider'a eklenecek, yalnızca bellekte kayıt tutan işleyici. */
export function createTraceStoreProcessor() {
  return {
    onStart(): void {},
    onEnd(span: FinishedSpanLike): void {
      try {
        recordFinishedSpan(span);
      } catch {
        // iz kaydı uygulamayı etkilememeli
      }
    },
    forceFlush(): Promise<void> {
      return Promise.resolve();
    },
    shutdown(): Promise<void> {
      return Promise.resolve();
    },
  };
}
