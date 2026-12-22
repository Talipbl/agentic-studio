import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { openDatabase, type AppDatabase } from "../db.ts";
import { getWorkflowRun, type WorkflowRunEvent } from "../workflow-runner.ts";
import { createWorkflow, listWorkflows, seedContentCreationWorkflows } from "../workflows.ts";
import { writeVersionedMarkdownFile } from "../export.ts";
import { NodeSqliteCheckpointer } from "./checkpointer.ts";
import {
  listWorkflowRunCheckpoints,
  runWorkflowWithLangGraph,
} from "./workflow-graph.ts";

type MockChatMessage = { role: string; content: string };

function startMockOpenAiServer(
  handler: (messages: MockChatMessage[], model: string) => Promise<string[]>,
): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/chat/completions") {
        res.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", async () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            model?: string;
            messages?: MockChatMessage[];
          };
          const parts = await handler(body.messages ?? [], body.model ?? "mock-model");
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          });
          for (const part of parts) {
            const payload = JSON.stringify({
              choices: [{ delta: { content: part } }],
            });
            res.write(`data: ${payload}\n\n`);
          }
          res.write("data: [DONE]\n\n");
          res.end();
        } catch (err) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: String(err) } }));
        }
      });
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        throw new Error("Mock server failed to bind");
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

describe("LangGraph Faz 0 + Faz 1 (Checkpointer & Workflow Graphs)", () => {
  let tmpDir: string;
  let dbPath: string;
  let db: AppDatabase;
  let mockServer: Server;
  let baseUrl: string;
  const providerId = "mock-openai-provider";
  let mockResponder: (messages: MockChatMessage[], model: string) => Promise<string[]>;

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "mar-lg-test-"));
    dbPath = join(tmpDir, "test.db");
    db = openDatabase(dbPath);

    mockResponder = async () => ["varsayilan"];
    const started = await startMockOpenAiServer((messages, model) =>
      mockResponder(messages, model),
    );
    mockServer = started.server;
    baseUrl = started.baseUrl;

    db.prepare(
      `INSERT INTO providers (id, name, kind, base_url, enabled)
       VALUES (?, ?, 'openai-compatible', ?, 1)`,
    ).run(providerId, "Mock OpenAI", baseUrl);
  });

  after(async () => {
    mockServer.closeAllConnections();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("NodeSqliteCheckpointer persists checkpoints across database reopen and supports deleteThread", async () => {
    const CounterState = Annotation.Root({
      count: Annotation<number>({
        reducer: (left, right) => left + right,
        default: () => 0,
      }),
    });

    const cp1 = new NodeSqliteCheckpointer(db);
    const graph = new StateGraph(CounterState)
      .addNode("inc", () => ({ count: 1 }))
      .addEdge(START, "inc")
      .addEdge("inc", END)
      .compile({ checkpointer: cp1 });

    const threadId = "thread-persist-check";
    const result1 = await graph.invoke({ count: 2 }, { configurable: { thread_id: threadId } });
    assert.equal(result1.count, 3);

    // Simulate server restart by opening a fresh DB handle to the same SQLite file
    const reopenedDb = openDatabase(dbPath);
    try {
      const cp2 = new NodeSqliteCheckpointer(reopenedDb);
      const tuple = await cp2.getTuple({ configurable: { thread_id: threadId } });
      assert.ok(tuple, "Checkpoint should survive DB reopen");
      assert.equal(tuple.checkpoint.channel_values.count, 3);

      const summaries = await cp2.listThreadSummaries(threadId);
      assert.ok(summaries.length >= 2);

      await cp2.deleteThread(threadId);
      const afterDelete = await cp2.getTuple({ configurable: { thread_id: threadId } });
      assert.equal(afterDelete, undefined);
    } finally {
      reopenedDb.close();
    }
  });

  it("runs sequential workflow through LangGraph with custom SSE deltas, DB persistence, and checkpoints", async () => {
    const seenPrompts: string[] = [];
    mockResponder = async (messages) => {
      const userPrompt = messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
      seenPrompts.push(userPrompt);
      if (seenPrompts.length === 1) {
        return ["Adım 1 ", "çıktısı."];
      }
      return ["Adım 2 ", "final özeti."];
    };

    const workflow = createWorkflow(db, {
      name: "Sıralı Test Akışı",
      mode: "sequential",
      steps: [
        {
          name: "Analiz",
          instruction: "Görevi analiz et.",
          targetType: "model",
          providerId,
          model: "mock-m1",
        },
        {
          name: "Özet",
          instruction: "Önceki adımı özetle.",
          targetType: "model",
          providerId,
          model: "mock-m2",
        },
      ],
    });

    const events: WorkflowRunEvent[] = [];
    const controller = new AbortController();
    const runId = await runWorkflowWithLangGraph(
      db,
      workflow,
      {
        input: "Yeni mimariyi değerlendir",
        workspaceDir: tmpDir,
        signal: controller.signal,
        fallbackModel: null,
      },
      async (event) => {
        events.push(event);
      },
    );

    assert.equal(events[0]?.type, "run_start");
    assert.ok(events.some((e) => e.type === "step_start" && e.stepIndex === 0));
    assert.ok(events.some((e) => e.type === "step_delta" && e.stepIndex === 0));
    assert.ok(events.some((e) => e.type === "step_done" && e.stepIndex === 0 && e.output === "Adım 1 çıktısı."));
    assert.ok(events.some((e) => e.type === "step_start" && e.stepIndex === 1));
    assert.ok(events.some((e) => e.type === "step_done" && e.stepIndex === 1 && e.output === "Adım 2 final özeti."));
    const last = events[events.length - 1];
    assert.equal(last?.type, "run_done");
    if (last?.type === "run_done") {
      assert.equal(last.status, "completed");
      assert.equal(last.finalOutput, "Adım 2 final özeti.");
    }

    // Second step prompt must receive first step output
    assert.equal(seenPrompts.length, 2);
    assert.ok(seenPrompts[1].includes("Adım 1 çıktısı."));

    const detail = getWorkflowRun(db, runId);
    assert.ok(detail);
    assert.equal(detail.run.status, "completed");
    assert.equal(detail.steps.length, 2);
    assert.equal(detail.steps[0].status, "completed");
    assert.equal(detail.steps[1].status, "completed");

    const checkpoints = await listWorkflowRunCheckpoints(db, runId);
    assert.ok(checkpoints.length >= 3, `Expected >= 3 checkpoints, got ${checkpoints.length}`);
  });

  it("runs team workflow through LangGraph Send fan-out and synthesizes specialist outputs", async () => {
    let synthPromptSeen = "";
    mockResponder = async (messages, model) => {
      const userPrompt = messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
      if (model === "manager-model" && userPrompt.includes("Görevi bu uzmanlara böl")) {
        return [
          JSON.stringify({
            tasks: [
              { specialist: "Backend Uzmanı", prompt: "API tasarımını çıkar" },
              { specialist: "Güvenlik Uzmanı", prompt: "Tehdit modelini çıkar" },
            ],
          }),
        ];
      }
      if (model === "backend-model") {
        return ["REST + ", "SSE tasarımı hazır."];
      }
      if (model === "security-model") {
        return ["Rate-limit ve ", "token doğrulaması şart."];
      }
      if (model === "manager-model") {
        synthPromptSeen = userPrompt;
        return ["Birleştirilmiş ", "final rapor."];
      }
      return ["beklenmeyen"];
    };

    const workflow = createWorkflow(db, {
      name: "Takım Test Akışı",
      mode: "team",
      steps: [
        {
          name: "Lider",
          instruction: "Görev böl ve sentezle",
          targetType: "model",
          providerId,
          model: "manager-model",
        },
        {
          name: "Backend Uzmanı",
          instruction: "API tasarımı",
          targetType: "model",
          providerId,
          model: "backend-model",
        },
        {
          name: "Güvenlik Uzmanı",
          instruction: "Güvenlik incelemesi",
          targetType: "model",
          providerId,
          model: "security-model",
        },
      ],
    });

    const events: WorkflowRunEvent[] = [];
    const runId = await runWorkflowWithLangGraph(
      db,
      workflow,
      {
        input: "Yeni ödeme uç noktası tasarla",
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
        fallbackModel: null,
      },
      async (event) => {
        events.push(event);
      },
    );

    assert.ok(events.some((e) => e.type === "step_done" && e.stepIndex === 0));
    assert.ok(events.some((e) => e.type === "step_done" && e.stepIndex === 1 && e.output === "REST + SSE tasarımı hazır."));
    assert.ok(events.some((e) => e.type === "step_done" && e.stepIndex === 2 && e.output === "Rate-limit ve token doğrulaması şart."));
    assert.ok(events.some((e) => e.type === "step_done" && e.stepIndex === 3 && e.output === "Birleştirilmiş final rapor."));

    assert.ok(synthPromptSeen.includes("REST + SSE tasarımı hazır."));
    assert.ok(synthPromptSeen.includes("Rate-limit ve token doğrulaması şart."));

    const detail = getWorkflowRun(db, runId);
    assert.ok(detail);
    assert.equal(detail.run.status, "completed");
    assert.equal(detail.steps.length, 4);
    assert.ok(detail.steps.every((s) => s.status === "completed"));

    const checkpoints = await listWorkflowRunCheckpoints(db, runId);
    assert.ok(checkpoints.length >= 4);
  });

  it("handles abort cancellation cleanly and marks remaining steps cancelled", async () => {
    const controller = new AbortController();
    mockResponder = async () => {
      controller.abort();
      return ["kısmi"];
    };

    const workflow = createWorkflow(db, {
      name: "İptal Test Akışı",
      mode: "sequential",
      steps: [
        {
          name: "Adım 1",
          instruction: "Başla",
          targetType: "model",
          providerId,
          model: "mock-abort",
        },
        {
          name: "Adım 2",
          instruction: "Çalışmamalı",
          targetType: "model",
          providerId,
          model: "mock-abort",
        },
      ],
    });

    const events: WorkflowRunEvent[] = [];
    const runId = await runWorkflowWithLangGraph(
      db,
      workflow,
      {
        input: "İptal edilecek görev",
        workspaceDir: tmpDir,
        signal: controller.signal,
        fallbackModel: null,
      },
      async (event) => {
        events.push(event);
      },
    );

    const last = events[events.length - 1];
    assert.equal(last?.type, "run_done");
    if (last?.type === "run_done") {
      assert.equal(last.status, "cancelled");
    }

    const detail = getWorkflowRun(db, runId);
    assert.ok(detail);
    assert.equal(detail.run.status, "cancelled");
    assert.equal(detail.steps[1].status, "cancelled");
  });

  it("supports conditional branches (on_failure and on_success)", async () => {
    mockResponder = async (_messages, model) => {
      if (model === "fail-model") {
        throw new Error("bilinçli hata");
      }
      if (model === "recover-model") {
        return ["Hata kurtarma çıktısı"];
      }
      return ["Başarı dalı çıktısı"];
    };

    const workflow = createWorkflow(db, {
      name: "Koşullu Dal Testi",
      mode: "sequential",
      steps: [
        {
          name: "Riskli Adım",
          instruction: "Dene",
          targetType: "model",
          providerId,
          model: "fail-model",
          condition: "always",
        },
        {
          name: "Başarı Dalı",
          instruction: "Yalnızca başarılıysa çalış",
          targetType: "model",
          providerId,
          model: "success-model",
          condition: "on_success",
        },
        {
          name: "Kurtarma Dalı",
          instruction: "Hata olursa kurtar",
          targetType: "model",
          providerId,
          model: "recover-model",
          condition: "on_failure",
        },
      ],
    });

    const events: WorkflowRunEvent[] = [];
    const runId = await runWorkflowWithLangGraph(
      db,
      workflow,
      {
        input: "Koşul testi",
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
        fallbackModel: null,
      },
      async (event) => {
        events.push(event);
      },
    );

    const detail = getWorkflowRun(db, runId);
    assert.ok(detail);
    assert.equal(detail.run.status, "completed");
    assert.equal(detail.steps[0].status, "failed");
    assert.ok(detail.steps[1].output.includes("Atlandı"));
    assert.equal(detail.steps[2].output, "Hata kurtarma çıktısı");
  });

  it("enforces maxLoops cap on revision steps", async () => {
    let attempts = 0;
    mockResponder = async () => {
      attempts += 1;
      return [`Deneme #${attempts} [REVIZE] eksik var`];
    };

    const workflow = createWorkflow(db, {
      name: "Döngü Tavanı Testi",
      mode: "sequential",
      steps: [
        {
          name: "Revizyon Adımı",
          instruction: "Gerekirse revize et",
          targetType: "model",
          providerId,
          model: "loop-model",
          maxLoops: 3,
        },
      ],
    });

    const runId = await runWorkflowWithLangGraph(
      db,
      workflow,
      {
        input: "Döngü testi",
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
        fallbackModel: null,
      },
      async () => undefined,
    );

    assert.equal(attempts, 3);
    const detail = getWorkflowRun(db, runId);
    assert.ok(detail);
    assert.equal(detail.run.status, "completed");
    assert.ok(detail.run.finalOutput.includes("Deneme #3"));
  });

  it("runs map-reduce over files using LangGraph Send", async () => {
    mockResponder = async (messages, model) => {
      const userPrompt = messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
      if (model === "list-model") {
        return ["src/a.ts\nsrc/b.ts"];
      }
      if (userPrompt.includes("src/a.ts")) {
        return ["A özeti"];
      }
      if (userPrompt.includes("src/b.ts")) {
        return ["B özeti"];
      }
      return ["diğer"];
    };

    const workflow = createWorkflow(db, {
      name: "Map-Reduce Testi",
      mode: "sequential",
      steps: [
        {
          name: "Dosyaları Listele",
          instruction: "Dosyaları çıkar",
          targetType: "model",
          providerId,
          model: "list-model",
        },
        {
          name: "Dosya Başına Özet",
          instruction: "Her dosyayı özetle",
          targetType: "model",
          providerId,
          model: "map-model",
          mapOver: "files",
        },
      ],
    });

    const runId = await runWorkflowWithLangGraph(
      db,
      workflow,
      {
        input: "Dosyaları incele",
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
        fallbackModel: null,
      },
      async () => undefined,
    );

    const detail = getWorkflowRun(db, runId);
    assert.ok(detail);
    assert.equal(detail.run.status, "completed");
    assert.ok(detail.run.finalOutput.includes("### src/a.ts\nA özeti"));
    assert.ok(detail.run.finalOutput.includes("### src/b.ts\nB özeti"));
  });

  it("seeds 5 content creation templates and writes versioned exports with sources", async () => {
    seedContentCreationWorkflows(db);
    const all = listWorkflows(db);
    const contentIds = [
      "builtin-content-readme",
      "builtin-content-pr",
      "builtin-content-changelog",
      "builtin-content-tech-brief",
      "builtin-content-commit",
    ];
    for (const id of contentIds) {
      assert.ok(all.some((w) => w.id === id), `Missing content template ${id}`);
    }

    const v1 = await writeVersionedMarkdownFile(
      tmpDir,
      "readme",
      "Proje Özeti",
      "# Proje Özeti\n\nİlk sürüm.",
      [
        {
          kind: "file",
          path: "README.md",
          startLine: 1,
          endLine: 10,
          snippet: "Kurulum adımları",
          score: 0.95,
        },
      ],
    );
    assert.equal(v1.version, 1);
    assert.equal(v1.filename, "proje-özeti-v1.md");
    assert.ok(v1.markdown.includes("Kaynaklar"));
    assert.ok(v1.markdown.includes("README.md"));

    const v2 = await writeVersionedMarkdownFile(
      tmpDir,
      "readme",
      "Proje Özeti",
      "# Proje Özeti\n\nİkinci sürüm.",
    );
    assert.equal(v2.version, 2);
    assert.equal(v2.filename, "proje-özeti-v2.md");
  });
});
