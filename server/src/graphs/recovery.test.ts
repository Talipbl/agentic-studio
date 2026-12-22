import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  clearInMemoryApprovalsForTest,
  initApprovalsStore,
  listPendingApprovals,
  requestApproval,
  resolveApproval,
} from "../approvals.ts";
import { completeText } from "../chat.ts";
import { openDatabase } from "../db.ts";
import { createProvider, getProviderRecord } from "../providers.ts";
import {
  buildOpsSummary,
  finishOrchestrationRunHistory,
  listRunSpans,
  recordSpan,
  upsertOrchestrationRunHistory,
} from "../telemetry.ts";
import {
  forceFlushOpenTelemetry,
  getActiveTraceContext,
  getOtelStatus,
  initOpenTelemetry,
  shutdownOpenTelemetry,
  withOtelSpan,
} from "../otel.ts";
import {
  listEmbeddedOtlpSpans,
  startEmbeddedOtlpReceiver,
  stopEmbeddedOtlpReceiver,
} from "../otel-receiver.ts";
import {
  listInterruptedOrchestrationRuns,
  recoverStaleRunningOrchestrationRuns,
  upsertOrchestrationRunRecord,
} from "./hitl-store.ts";

describe("Dilim 1 — Observability, Monitoring & Reliable Recovery", () => {
  it("records run spans and computes 24h ops summary (p50/p95 and error rate)", () => {
    const dir = mkdtempSync(join(tmpdir(), "mar-ops-"));
    const db = openDatabase(join(dir, "app.db"));
    try {
      upsertOrchestrationRunHistory(db, { runId: "run-1", sessionId: "s-1", task: "Görev 1", status: "running" });
      finishOrchestrationRunHistory(db, "run-1", "completed");

      upsertOrchestrationRunHistory(db, { runId: "run-2", sessionId: "s-1", task: "Görev 2", status: "running" });
      finishOrchestrationRunHistory(db, "run-2", "failed", "Örnek hata");

      recordSpan(db, { runId: "run-1", kind: "step", name: "Adım A", status: "ok", provider: "ollama", model: "qwen", latencyMs: 100 });
      recordSpan(db, { runId: "run-1", kind: "step", name: "Adım B", status: "ok", provider: "ollama", model: "qwen", latencyMs: 300 });
      recordSpan(db, { runId: "run-2", kind: "step", name: "Adım C", status: "error", provider: "ollama", model: "qwen", latencyMs: 900, error: "Boom" });

      const spans = listRunSpans(db, "run-1");
      assert.equal(spans.length, 2);
      assert.equal(spans[0].name, "Adım A");

      const summary = buildOpsSummary(db, {
        activeRuns: 1,
        queueDepth: 0,
        sidecar: { reachable: true, engine: "llamaindex-chroma", embedding: "all-MiniLM-L6-v2" },
      });
      assert.equal(summary.activeRuns, 1);
      assert.equal(summary.last24h.totalRuns, 2);
      assert.equal(summary.last24h.failedRuns, 1);
      assert.equal(summary.last24h.errorRate, 50);
      assert.equal(summary.last24h.p50StepLatencyMs, 300);
      assert.equal(summary.last24h.p95StepLatencyMs, 900);
      assert.equal(summary.recentErrors.length, 1);
      assert.equal(summary.recentErrors[0].error, "Boom");
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("persists pending chat approvals across simulated server restarts", () => {
    const dir = mkdtempSync(join(tmpdir(), "mar-approval-"));
    const dbPath = join(dir, "app.db");
    const db1 = openDatabase(dbPath);
    try {
      clearInMemoryApprovalsForTest();
      initApprovalsStore(db1);

      const controller = new AbortController();
      const { id } = requestApproval({
        chatId: "chat-1",
        toolName: "write_file",
        args: { path: "README.md" },
        signal: controller.signal,
      });

      assert.equal(listPendingApprovals().some((a) => a.id === id), true);

      // Sunucu yeniden başlatma simülasyonu: bellek temizlenir, DB yeniden açılır
      clearInMemoryApprovalsForTest();
      assert.equal(listPendingApprovals().length, 0);
      db1.close();

      const db2 = openDatabase(dbPath);
      try {
        const restored = initApprovalsStore(db2);
        assert.equal(restored.length, 1);
        assert.equal(restored[0].id, id);
        assert.equal(restored[0].toolName, "write_file");

        const resolved = resolveApproval(id, true);
        assert.equal(resolved, true);
        assert.equal(listPendingApprovals().length, 0);

        const row = db2
          .prepare("SELECT status FROM pending_approvals WHERE id = ?")
          .get(id) as { status: string };
        assert.equal(row.status, "approved");
      } finally {
        clearInMemoryApprovalsForTest();
        db2.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("marks stale running orchestration runs as interrupted on restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "mar-crash-"));
    const db = openDatabase(join(dir, "app.db"));
    try {
      upsertOrchestrationRunRecord(db, {
        runId: "crash-run-1",
        studioSessionId: "session-9",
        workspaceDir: dir,
        plan: {
          planId: "plan-1",
          task: "Yarım kalan görev",
          domain: "coding",
          domainLabel: "Kodlama",
          decidedBy: "manager_auto",
          presetName: null,
          reasoning: "test",
          steps: [],
          managerActions: [],
          relevantProfiles: [],
          managerMode: "auto",
          managerProviderId: null,
          managerModel: null,
          managerLabel: null,
        },
      });
      upsertOrchestrationRunHistory(db, {
        runId: "crash-run-1",
        sessionId: "session-9",
        task: "Yarım kalan görev",
        status: "running",
      });

      const recovered = recoverStaleRunningOrchestrationRuns(db);
      assert.deepEqual(recovered, ["crash-run-1"]);

      const interrupted = listInterruptedOrchestrationRuns(db);
      assert.equal(interrupted.length, 1);
      assert.equal(interrupted[0].runId, "crash-run-1");
      assert.equal(interrupted[0].pendingApproval, null);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("retries transient 503 LLM responses before succeeding", async () => {
    let attempts = 0;
    const server = createServer((_req, res) => {
      attempts += 1;
      if (attempts === 1) {
        res.statusCode = 503;
        res.end("temporary unavailable");
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/event-stream");
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Merhaba" } }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === "object");

    const dir = mkdtempSync(join(tmpdir(), "mar-retry-"));
    const db = openDatabase(join(dir, "app.db"));
    try {
      const created = createProvider(db, {
        name: "MockRetry",
        kind: "openai-compatible",
        baseUrl: `http://127.0.0.1:${address.port}`,
      });
      const provider = getProviderRecord(db, created.id);
      assert.ok(provider);

      const text = await completeText(
        provider,
        "mock-model",
        [{ role: "user", content: "Selam" }],
        new AbortController().signal,
      );
      assert.equal(text, "Merhaba");
      assert.equal(attempts, 2);
    } finally {
      server.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exports recorded spans and active traces to a local OTLP/HTTP receiver", async () => {
    const receivedPayloads: Array<{ url: string; body: string }> = [];
    const otlpServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        receivedPayloads.push({
          url: req.url ?? "",
          body: Buffer.concat(chunks).toString("utf8"),
        });
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end("{}");
      });
    });

    await new Promise<void>((resolve) => otlpServer.listen(0, "127.0.0.1", () => resolve()));
    const address = otlpServer.address();
    assert.ok(address && typeof address === "object");

    const dir = mkdtempSync(join(tmpdir(), "mar-otel-"));
    const db = openDatabase(join(dir, "app.db"));
    try {
      const status = initOpenTelemetry({
        enabled: true,
        endpoint: `http://127.0.0.1:${address.port}`,
        serviceName: "agentic-studio-test",
        scheduledDelayMillis: 50,
      });
      assert.equal(status.enabled, true);

      let capturedTraceId = "";
      await withOtelSpan("http.test.request", { "http.request.method": "GET" }, async () => {
        const ctx = getActiveTraceContext();
        assert.ok(ctx?.traceId);
        capturedTraceId = ctx.traceId;
        recordSpan(db, {
          runId: "otel-run-1",
          kind: "llm",
          name: "chat_round_1",
          status: "ok",
          provider: "ollama",
          model: "qwen3",
          tokensIn: 120,
          tokensOut: 45,
          latencyMs: 85,
        });
      });

      await forceFlushOpenTelemetry();
      assert.ok(capturedTraceId.length >= 16);
      assert.ok(getOtelStatus().exportedSpans >= 2);
      assert.ok(receivedPayloads.length >= 1);
      assert.equal(receivedPayloads[0].url, "/v1/traces");

      const combined = receivedPayloads.map((p) => p.body).join("\n");
      assert.ok(combined.includes("agentic-studio-test"));
      assert.ok(combined.includes("llm:chat_round_1"));
      assert.ok(combined.includes("otel-run-1"));
      assert.ok(combined.includes("qwen3"));
    } finally {
      await shutdownOpenTelemetry();
      otlpServer.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts embedded OTLP receiver automatically and ingests exported spans", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mar-otel-emb-"));
    const db = openDatabase(join(dir, "app.db"));
    try {
      const receiver = await startEmbeddedOtlpReceiver({ host: "127.0.0.1", port: 0 });
      assert.equal(receiver.started, true);
      // port 0 ile rastgele port açıldığında gerçek portu test etmek için sabit yüksek port kullanalım
      stopEmbeddedOtlpReceiver();

      const testPort = 44318 + Math.floor(Math.random() * 1000);
      const started = await startEmbeddedOtlpReceiver({ host: "127.0.0.1", port: testPort });
      assert.equal(started.started, true);

      initOpenTelemetry({
        enabled: true,
        endpoint: started.endpoint,
        serviceName: "agentic-studio-embedded-test",
        receiverMode: "embedded",
        scheduledDelayMillis: 50,
      });

      recordSpan(db, {
        runId: "emb-run-1",
        kind: "step",
        name: "EmbeddedStep",
        status: "ok",
        provider: "ollama",
        model: "qwen3",
        latencyMs: 42,
      });

      await forceFlushOpenTelemetry();
      const spans = listEmbeddedOtlpSpans(20);
      assert.ok(spans.some((s) => s.name === "step:EmbeddedStep" && s.serviceName === "agentic-studio-embedded-test"));
    } finally {
      await shutdownOpenTelemetry();
      stopEmbeddedOtlpReceiver();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
