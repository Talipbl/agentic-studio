import { createServer, type Server } from "node:http";

export type EmbeddedOtlpSpan = {
  traceId: string;
  spanId: string;
  name: string;
  serviceName: string;
  startTimeUnixNano?: string;
  endTimeUnixNano?: string;
  receivedAt: string;
};

const MAX_STORED_SPANS = 200;
let server: Server | null = null;
let receiverHost = "127.0.0.1";
let receiverPort = 4318;
let externalDetected = false;
const storedSpans: EmbeddedOtlpSpan[] = [];

function ingestOtlpPayload(raw: string): number {
  let count = 0;
  try {
    const parsed = JSON.parse(raw) as {
      resourceSpans?: Array<{
        resource?: { attributes?: Array<{ key?: string; value?: { stringValue?: string } }> };
        scopeSpans?: Array<{
          spans?: Array<{
            traceId?: string;
            spanId?: string;
            name?: string;
            startTimeUnixNano?: string;
            endTimeUnixNano?: string;
          }>;
        }>;
      }>;
    };
    const now = new Date().toISOString();
    for (const rs of parsed.resourceSpans ?? []) {
      const svcAttr = rs.resource?.attributes?.find((a) => a.key === "service.name");
      const serviceName = svcAttr?.value?.stringValue ?? "unknown";
      for (const ss of rs.scopeSpans ?? []) {
        for (const sp of ss.spans ?? []) {
          storedSpans.push({
            traceId: sp.traceId ?? "",
            spanId: sp.spanId ?? "",
            name: sp.name ?? "unnamed",
            serviceName,
            startTimeUnixNano: sp.startTimeUnixNano,
            endTimeUnixNano: sp.endTimeUnixNano,
            receivedAt: now,
          });
          count += 1;
        }
      }
    }
    if (storedSpans.length > MAX_STORED_SPANS) {
      storedSpans.splice(0, storedSpans.length - MAX_STORED_SPANS);
    }
  } catch {
    // geçersiz JSON yoksayılır
  }
  return count;
}

export async function startEmbeddedOtlpReceiver(options?: {
  host?: string;
  port?: number;
}): Promise<{ started: boolean; externalDetected: boolean; endpoint: string }> {
  const host = options?.host ?? process.env.MAR_OTEL_RECEIVER_HOST ?? "127.0.0.1";
  const port = options?.port ?? (Number(process.env.MAR_OTEL_RECEIVER_PORT ?? "4318") || 4318);
  receiverHost = host;
  receiverPort = port;
  const endpoint = `http://${host}:${port}`;

  if (server) {
    return { started: true, externalDetected: false, endpoint };
  }

  return new Promise((resolve) => {
    const httpServer = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/health") {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true, service: "embedded-otlp-receiver", spans: storedSpans.length }));
        return;
      }
      if (req.method === "POST" && req.url?.startsWith("/v1/traces")) {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          ingestOtlpPayload(Buffer.concat(chunks).toString("utf8"));
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.end("{}");
        });
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    httpServer.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        externalDetected = true;
        resolve({ started: false, externalDetected: true, endpoint });
        return;
      }
      resolve({ started: false, externalDetected: false, endpoint });
    });

    httpServer.listen(port, host, () => {
      server = httpServer;
      externalDetected = false;
      resolve({ started: true, externalDetected: false, endpoint });
    });
  });
}

export function stopEmbeddedOtlpReceiver(): void {
  if (!server) return;
  const current = server;
  server = null;
  current.close();
}

export function getEmbeddedOtlpStatus(): {
  running: boolean;
  externalDetected: boolean;
  endpoint: string;
  storedSpanCount: number;
} {
  return {
    running: server !== null,
    externalDetected,
    endpoint: `http://${receiverHost}:${receiverPort}`,
    storedSpanCount: storedSpans.length,
  };
}

export function listEmbeddedOtlpSpans(limit = 50): EmbeddedOtlpSpan[] {
  return storedSpans.slice(-Math.max(1, limit)).reverse();
}
