import {
  SpanKind as OtelSpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Span,
} from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import { createTraceStoreProcessor } from "./otel-trace-store.ts";

const DEFAULT_OTLP_ENDPOINT = "http://127.0.0.1:4318";
const DEFAULT_SERVICE_NAME = "agentic-studio-server";
const TRACER_NAME = "agentic-studio";

export type OtelStatus = {
  enabled: boolean;
  endpoint: string;
  serviceName: string;
  exportedSpans: number;
  receiverMode: "embedded" | "external" | "disabled";
};

let provider: NodeTracerProvider | null = null;
let enabled = false;
let configuredEndpoint = DEFAULT_OTLP_ENDPOINT;
let configuredServiceName = DEFAULT_SERVICE_NAME;
let exportedSpans = 0;
let receiverMode: "embedded" | "external" | "disabled" = "disabled";

function resolveTraceUrl(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/v1/traces")) {
    return trimmed;
  }
  return `${trimmed}/v1/traces`;
}

export function initOpenTelemetry(options?: {
  enabled?: boolean;
  endpoint?: string;
  serviceName?: string;
  scheduledDelayMillis?: number;
  receiverMode?: "embedded" | "external" | "disabled";
}): OtelStatus {
  const envFlag = process.env.MAR_OTEL_ENABLED?.trim();
  const envEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();

  // Varsayılan olarak uygulama ile birlikte açıktır; MAR_OTEL_ENABLED=0 ile kapatılabilir.
  const shouldEnable =
    options?.enabled !== undefined
      ? options.enabled
      : envFlag === "0"
        ? false
        : true;

  configuredEndpoint = options?.endpoint?.trim() || envEndpoint || DEFAULT_OTLP_ENDPOINT;
  configuredServiceName =
    options?.serviceName?.trim() || process.env.OTEL_SERVICE_NAME?.trim() || DEFAULT_SERVICE_NAME;

  if (!shouldEnable) {
    enabled = false;
    receiverMode = "disabled";
    return getOtelStatus();
  }

  receiverMode = options?.receiverMode ?? (envEndpoint ? "external" : "embedded");

  if (provider) {
    void provider.shutdown().catch(() => undefined);
    provider = null;
  }

  const exporter = new OTLPTraceExporter({
    url: resolveTraceUrl(configuredEndpoint),
    timeoutMillis: 3000,
  });

  const processor = new BatchSpanProcessor(exporter, {
    scheduledDelayMillis: options?.scheduledDelayMillis ?? 1000,
    exportTimeoutMillis: 3000,
    maxExportBatchSize: 64,
  });

  provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: configuredServiceName,
      [ATTR_SERVICE_VERSION]: "0.1.0",
    }),
    // Uygulama içi iz deposu, dışa aktarım hedefinden bağımsız olarak çalışır.
    spanProcessors: [createTraceStoreProcessor(), processor],
  });
  provider.register();
  enabled = true;
  exportedSpans = 0;

  return getOtelStatus();
}

export function getOtelStatus(): OtelStatus {
  return {
    enabled,
    endpoint: configuredEndpoint,
    serviceName: configuredServiceName,
    exportedSpans,
    receiverMode,
  };
}

export function getActiveTraceContext(): { traceId: string; spanId: string } | null {
  const active = trace.getActiveSpan();
  if (!active) return null;
  const ctx = active.spanContext();
  if (!ctx?.traceId || !ctx?.spanId) return null;
  return { traceId: ctx.traceId, spanId: ctx.spanId };
}

export function emitRecordedOtelSpan(input: {
  runId: string;
  kind: "plan" | "step" | "llm" | "tool" | "cli";
  name: string;
  status: "ok" | "error" | "stopped" | "running";
  provider?: string | null;
  model?: string | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  latencyMs: number;
  error?: string | null;
}): void {
  if (!enabled || !provider) {
    return;
  }
  const tracer = provider.getTracer(TRACER_NAME, "0.1.0");
  const endMs = Date.now();
  const startMs = Math.max(0, endMs - Math.max(0, Math.round(input.latencyMs)));

  const attributes: Attributes = {
    "mar.run_id": input.runId,
    "mar.span_kind": input.kind,
    "mar.latency_ms": Math.max(0, Math.round(input.latencyMs)),
  };
  if (input.provider) {
    attributes["gen_ai.system"] = input.provider;
    attributes["mar.provider"] = input.provider;
  }
  if (input.model) {
    attributes["gen_ai.request.model"] = input.model;
  }
  if (typeof input.tokensIn === "number") {
    attributes["gen_ai.usage.input_tokens"] = input.tokensIn;
  }
  if (typeof input.tokensOut === "number") {
    attributes["gen_ai.usage.output_tokens"] = input.tokensOut;
  }

  const span = tracer.startSpan(`${input.kind}:${input.name}`, {
    kind: input.kind === "llm" || input.kind === "cli" ? OtelSpanKind.CLIENT : OtelSpanKind.INTERNAL,
    startTime: startMs,
    attributes,
  });

  if (input.status === "error") {
    span.setStatus({
      code: SpanStatusCode.ERROR,
      message: input.error ?? "span error",
    });
  } else {
    span.setStatus({ code: SpanStatusCode.OK });
  }
  span.end(endMs);
  exportedSpans += 1;
}

export async function withOtelSpan<T>(
  name: string,
  attributes: Attributes,
  fn: (span: Span | null) => Promise<T>,
  kind: OtelSpanKind = OtelSpanKind.INTERNAL,
): Promise<T> {
  if (!enabled || !provider) {
    return fn(null);
  }
  const tracer = provider.getTracer(TRACER_NAME, "0.1.0");
  return tracer.startActiveSpan(name, { kind, attributes }, async (span) => {
    try {
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : String(error),
      });
      if (error instanceof Error) {
        span.recordException(error);
      }
      throw error;
    } finally {
      span.end();
      exportedSpans += 1;
    }
  });
}

export async function forceFlushOpenTelemetry(): Promise<void> {
  if (!provider) return;
  await provider.forceFlush();
}

export async function shutdownOpenTelemetry(): Promise<void> {
  if (!provider) {
    enabled = false;
    return;
  }
  const current = provider;
  provider = null;
  enabled = false;
  await current.shutdown();
}
