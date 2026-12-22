import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { openDatabase, type AppDatabase } from "../db.ts";
import {
  cancelOrchestrationRun,
  sendMessageToActiveRun,
  type OrchestrationEvent,
  type OrchestratorPlan,
  type PlannedStep,
} from "../orchestrator.ts";
import { startDetachedOrchestration, subscribeToDetachedRun } from "../run-bus.ts";
import {
  executeOrchestrationGraph,
  listOrchestrationRunCheckpoints,
} from "./orchestrator-graph.ts";

type MockChatMessage = { role: string; content: string };

function startMockOpenAiServer(
  handler: (messages: MockChatMessage[], model: string) => Promise<string[]>,
): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              { id: "manager-model" },
              { id: "model-a" },
              { id: "model-b" },
              { id: "model-synth" },
              { id: "lead-model" },
              { id: "coder-model" },
              { id: "verifier-model" },
              { id: "slow-model" },
              { id: "cancel-model" },
            ],
          }),
        );
        return;
      }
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
            stream?: boolean;
          };
          const parts = await handler(body.messages ?? [], body.model ?? "mock-model");
          if (body.stream === false) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                choices: [{ message: { role: "assistant", content: parts.join("") } }],
              }),
            );
            return;
          }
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

function makePlan(
  providerId: string,
  task: string,
  steps: PlannedStep[],
): OrchestratorPlan {
  return {
    planId: `plan-${Math.random().toString(36).slice(2, 10)}`,
    task,
    domain: "coding",
    domainLabel: "Kodlama",
    decidedBy: "manager_auto",
    presetName: null,
    reasoning: "Test planı",
    steps,
    relevantProfiles: [],
    managerMode: "explicit",
    managerProviderId: providerId,
    managerModel: "manager-model",
    managerLabel: "Mock Manager",
  };
}

describe("LangGraph Faz 2 (Autonomous Orchestrator Graph)", () => {
  let tmpDir: string;
  let dbPath: string;
  let db: AppDatabase;
  let mockServer: Server;
  let baseUrl: string;
  const providerId = "mock-orch-provider";
  let mockResponder: (messages: MockChatMessage[], model: string) => Promise<string[]>;

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "mar-lg-orch-test-"));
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
    ).run(providerId, "Mock Orch OpenAI", baseUrl);
  });

  after(async () => {
    mockServer.closeAllConnections();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("executes parallel DAG fan-out via Send, waits for dependencies, and persists checkpoints", async () => {
    let synthPrompt = "";
    mockResponder = async (messages, model) => {
      const prompt = messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
      if (model === "model-a") return ["A sonucu ", "tamam."];
      if (model === "model-b") return ["B sonucu ", "tamam."];
      if (model === "model-synth") {
        synthPrompt = prompt;
        return ["Sentez ", "nihai karar."];
      }
      return ["ok"];
    };

    const plan = makePlan(providerId, "Paralel DAG görevi", [
      {
        id: "step-a",
        name: "Ajan A",
        instruction: "A parçasını çöz",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "model-a",
        targetLabel: "Model A",
        reason: "Paralel 1",
        score: 0.9,
        recommendedKey: `model:${providerId}:model-a`,
        isSubAgent: true,
      },
      {
        id: "step-b",
        name: "Ajan B",
        instruction: "B parçasını çöz",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "model-b",
        targetLabel: "Model B",
        reason: "Paralel 2",
        score: 0.9,
        recommendedKey: `model:${providerId}:model-b`,
        isSubAgent: true,
      },
      {
        id: "step-c",
        name: "Sentez Ajanı",
        instruction: "A ve B sonuçlarını birleştir",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "model-synth",
        targetLabel: "Model Synth",
        reason: "Birleştirme",
        score: 0.95,
        recommendedKey: `model:${providerId}:model-synth`,
        dependsOn: ["step-a", "step-b"],
        isSubAgent: false,
      },
    ]);

    const runId = "orch-dag-test-1";
    const events: OrchestrationEvent[] = [];
    await executeOrchestrationGraph(
      db,
      {
        runId,
        plan,
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
      },
      async (ev) => {
        events.push(ev);
      },
    );

    assert.equal(events[0]?.type, "run_started");
    assert.ok(events.some((e) => e.type === "plan_ready"));
    assert.ok(events.some((e) => e.type === "step_waiting" && e.stepIndex === 2));
    assert.ok(events.some((e) => e.type === "step_done" && e.stepIndex === 0));
    assert.ok(events.some((e) => e.type === "step_done" && e.stepIndex === 1));
    assert.ok(events.some((e) => e.type === "step_done" && e.stepIndex === 2));

    assert.ok(synthPrompt.includes("A sonucu tamam."));
    assert.ok(synthPrompt.includes("B sonucu tamam."));

    const doneEvent = events.find((e) => e.type === "orchestration_done");
    assert.ok(doneEvent && doneEvent.type === "orchestration_done");
    assert.equal(doneEvent.status, "completed");
    assert.equal(doneEvent.finalOutput, "Sentez nihai karar.");
    assert.equal(doneEvent.finalStepName, "Sentez Ajanı");

    const checkpoints = await listOrchestrationRunCheckpoints(db, runId);
    assert.ok(checkpoints.length >= 4, `Expected >= 4 checkpoints, got ${checkpoints.length}`);
  });

  it("supports dynamic [[SUBAGENT:...]] spawning and parent synthesis round", async () => {
    let parentCalls = 0;
    mockResponder = async (messages, model) => {
      const prompt = messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
      if (prompt.includes("XSS kontrolü yap") && !prompt.includes("Önceki delegasyon kararın")) {
        return ["XSS bulgusu yok."];
      }
      if (model === "lead-model") {
        if (parentCalls === 0) {
          parentCalls += 1;
          return [
            'Alt uzman çağırıyorum: [[SUBAGENT: {"name":"Alt Güvenlik","instruction":"XSS kontrolü yap"}]]',
          ];
        }
        assert.ok(prompt.includes("XSS bulgusu yok."));
        return ["Temiz entegre final rapor."];
      }
      return ["Temiz entegre final rapor."];
    };

    const plan = makePlan(providerId, "Dinamik alt ajan testi", [
      {
        id: "lead-1",
        name: "Baş Mimar",
        instruction: "Gerekirse alt ajan çağır ve sentezle",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "lead-model",
        targetLabel: "Lead Model",
        reason: "Ana adım",
        score: 0.9,
        recommendedKey: `model:${providerId}:lead-model`,
      },
    ]);

    const events: OrchestrationEvent[] = [];
    await executeOrchestrationGraph(
      db,
      {
        runId: "orch-subagent-test",
        plan,
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
      },
      async (ev) => {
        events.push(ev);
      },
    );

    assert.ok(events.some((e) => e.type === "subagent_spawned" && e.step.name === "Alt Güvenlik"));
    const done = events.find((e) => e.type === "orchestration_done");
    assert.ok(done && done.type === "orchestration_done");
    assert.equal(done.status, "completed");
    assert.equal(done.finalOutput, "Temiz entegre final rapor.");
  });

  it("appends automatic remediation step when verification reports BAŞARISIZ", async () => {
    let coderCalls = 0;
    mockResponder = async (_messages, model) => {
      if (model === "coder-model") {
        coderCalls += 1;
        return coderCalls === 1 ? ["İlk kodlama tamam."] : ["Düzeltme uygulandı ve geçti."];
      }
      if (model === "verifier-model") {
        return ["Genel Sonuç: BAŞARISIZ\nEksik test dosyası bulundu."];
      }
      return ["ok"];
    };

    const plan = makePlan(providerId, "Doğrulama kapısı testi", [
      {
        id: "coder",
        name: "Kodlayıcı",
        instruction: "Özelliği yaz",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "coder-model",
        targetLabel: "Coder",
        reason: "Kod",
        score: 0.9,
        recommendedKey: `model:${providerId}:coder-model`,
      },
      {
        id: "verifier",
        name: "Doğrulayıcı",
        instruction: "Doğrula",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "verifier-model",
        targetLabel: "Verifier",
        reason: "Test",
        score: 0.9,
        recommendedKey: `model:${providerId}:verifier-model`,
        dependsOn: ["coder"],
      },
    ]);

    const events: OrchestrationEvent[] = [];
    await executeOrchestrationGraph(
      db,
      {
        runId: "orch-remediation-test",
        plan,
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
      },
      async (ev) => {
        events.push(ev);
      },
    );

    assert.ok(events.some((e) => e.type === "step_appended" && e.step.name.includes("Düzeltme")));
    assert.equal(coderCalls, 2);
    const done = events.find((e) => e.type === "orchestration_done");
    assert.ok(done && done.type === "orchestration_done");
    assert.equal(done.status, "completed");
    assert.equal(done.finalOutput, "Düzeltme uygulandı ve geçti.");
  });

  it("integrates with run-bus detached execution and live user message step spawning", async () => {
    let releaseFirstStep!: () => void;
    let slowCount = 0;
    const firstStepStarted = new Promise<void>((resolve) => {
      mockResponder = async (_messages, model) => {
        if (model === "manager-model") {
          return [
            JSON.stringify({
              action: "spawn_step",
              reply: "Ek performans kontrol adımı eklendi.",
              name: "Canlı Performans Kontrolü",
              instruction: "Performansı ölç",
              targetType: "model",
              targetId: providerId,
              providerId,
              model: "model-a",
              dependsOnStepIndices: [0],
            }),
          ];
        }
        if (model === "slow-model" && slowCount === 0) {
          slowCount += 1;
          resolve();
          await new Promise<void>((r) => {
            releaseFirstStep = r;
          });
          return ["İlk adım bitti."];
        }
        return ["Performans ölçümü tamam."];
      };
    });

    const plan = makePlan(providerId, "Run-bus canlı mesaj testi", [
      {
        id: "slow-1",
        name: "Ana Adım",
        instruction: "Çalış",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "slow-model",
        targetLabel: "Slow Model",
        reason: "Ana",
        score: 0.9,
        recommendedKey: `model:${providerId}:slow-model`,
      },
    ]);

    const rec = startDetachedOrchestration(db, {
      studioSessionId: "session-test-1",
      plan,
      workspaceDir: tmpDir,
      notifyOnDone: false,
    });

    const seen: OrchestrationEvent[] = [];
    const sub = subscribeToDetachedRun(rec, 0, (entry) => {
      seen.push(entry.event);
    });

    await firstStepStarted;
    const liveResult = await sendMessageToActiveRun(rec.runId, "Bir de performans kontrolü ekle");
    assert.ok(liveResult);
    assert.equal(liveResult.action, "spawn_step");

    releaseFirstStep();
    await sub.done;

    assert.ok(seen.some((e) => e.type === "manager_live_reply" && e.action === "spawn_step"));
    assert.ok(
      seen.some((e) => e.type === "step_appended" && e.step.name === "Canlı Performans Kontrolü"),
    );
    assert.ok(seen.some((e) => e.type === "step_done" && e.stepIndex === 1));
    const done = seen.find((e) => e.type === "orchestration_done");
    assert.ok(done && done.type === "orchestration_done");
    assert.equal(done.status, "completed");
  });

  it("handles run cancellation via cancelOrchestrationRun cleanly", async () => {
    const runId = "orch-cancel-test";
    mockResponder = async () => {
      cancelOrchestrationRun(runId);
      return ["kısmi"];
    };

    const plan = makePlan(providerId, "İptal testi", [
      {
        id: "c-1",
        name: "Adım 1",
        instruction: "Başla",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "cancel-model",
        targetLabel: "Cancel Model",
        reason: "Test",
        score: 0.9,
        recommendedKey: `model:${providerId}:cancel-model`,
      },
    ]);

    const events: OrchestrationEvent[] = [];
    await executeOrchestrationGraph(
      db,
      {
        runId,
        plan,
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
      },
      async (ev) => {
        events.push(ev);
      },
    );

    const done = events.find((e) => e.type === "orchestration_done");
    assert.ok(done && done.type === "orchestration_done");
    assert.equal(done.status, "stopped");
  });
});
