import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { openDatabase, type AppDatabase } from "../db.ts";
import {
  cancelOrchestrationStep,
  detectExecutionBlocker,
  detectVerificationFailure,
  sendMessageToActiveRun,
  type OrchestrationEvent,
  type OrchestratorPlan,
  type PlannedStep,
} from "../orchestrator.ts";
import { startDetachedOrchestration, subscribeToDetachedRun } from "../run-bus.ts";
import { cancelWorkflowRun, getWorkflowRun, type WorkflowRunEvent } from "../workflow-runner.ts";
import { createWorkflow } from "../workflows.ts";
import {
  executeOrchestrationGraph,
  resolveCompatibleResumeSessionId,
} from "./orchestrator-graph.ts";
import { runWorkflowWithLangGraph } from "./workflow-graph.ts";

type MockChatMessage = { role: string; content: string };

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("Could not allocate free port"));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

function startMockOpenAiServer(
  handler: (messages: MockChatMessage[], model: string) => Promise<{ status?: number; chunks: string[] }>,
): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              { id: "manager-model" },
              { id: "blocked-model" },
              { id: "writable-model" },
              { id: "broken-model" },
              { id: "backup-model" },
              { id: "lead-model" },
              { id: "steer-model" },
              { id: "parallel-a" },
              { id: "parallel-b" },
              { id: "replay-model" },
              { id: "team-mgr" },
              { id: "team-s1" },
              { id: "team-s2" },
              { id: "e2e-model" },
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
          };
          const reply = await handler(body.messages ?? [], body.model ?? "mock");
          if (reply.status && reply.status >= 400) {
            res.writeHead(reply.status, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: reply.chunks.join("") } }));
            return;
          }
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
          });
          for (const part of reply.chunks) {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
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

function makePlan(providerId: string, task: string, steps: PlannedStep[]): OrchestratorPlan {
  return {
    planId: `reg-plan-${Math.random().toString(36).slice(2, 10)}`,
    task,
    domain: "coding",
    domainLabel: "Kodlama",
    decidedBy: "manager_auto",
    presetName: null,
    reasoning: "Regresyon testi",
    steps,
    relevantProfiles: [],
    managerMode: "explicit",
    managerProviderId: providerId,
    managerModel: "manager-model",
    managerLabel: "Mock Manager",
  };
}

async function readSseJsonEvents(response: Response): Promise<Array<Record<string, unknown>>> {
  const text = await response.text();
  const events: Array<Record<string, unknown>> = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      events.push(JSON.parse(payload) as Record<string, unknown>);
    } catch {
      // yoksay
    }
  }
  return events;
}

describe("LangGraph End-to-End & Past-Fix Regressions", () => {
  let tmpDir: string;
  let dbPath: string;
  let db: AppDatabase;
  let mockServer: Server;
  let mockBaseUrl: string;
  const providerId = "mock-reg-provider";
  let mockResponder: (
    messages: MockChatMessage[],
    model: string,
  ) => Promise<{ status?: number; chunks: string[] }>;

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "mar-lg-e2e-"));
    dbPath = join(tmpDir, "reg.db");
    db = openDatabase(dbPath);

    mockResponder = async () => ({ chunks: ["ok"] });
    const started = await startMockOpenAiServer((messages, model) =>
      mockResponder(messages, model),
    );
    mockServer = started.server;
    mockBaseUrl = started.baseUrl;

    db.prepare(
      `INSERT INTO providers (id, name, kind, base_url, enabled)
       VALUES (?, ?, 'openai-compatible', ?, 1)`,
    ).run(providerId, "Mock Regression OpenAI", mockBaseUrl);
  });

  after(async () => {
    mockServer.closeAllConnections();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("preserves tr-TR case-insensitive blocker & verification failure detectors", () => {
    assert.equal(detectExecutionBlocker("YAZMA İZNİ YOK: salt-okunur sandbox"), true);
    assert.equal(detectExecutionBlocker("Dosyayı oluşturup düzenleyemem (Permission Denied)"), true);
    assert.equal(detectExecutionBlocker("Her şey başarıyla oluşturuldu."), false);

    assert.equal(detectVerificationFailure("Genel Sonuç: **BAŞARISIZ**\nDerleme hatası"), true);
    assert.equal(detectVerificationFailure("Durum: BAŞARISIZ"), true);
    assert.equal(detectVerificationFailure("Genel Sonuç: BAŞARILI"), false);
  });

  it("never leaks externalSessionId across CLI channels after reassignment (Antigravity -> Codex bug)", () => {
    const existingAntigravityAgent = {
      targetType: "cli" as const,
      targetId: "antigravity",
      externalSessionId: "8a53e01a-4603-4ee6-9cd7-c7f7b75661ec",
    };

    // Aynı CLI kanalında devam ederken session korunur
    assert.equal(
      resolveCompatibleResumeSessionId(
        { targetType: "cli", targetId: "antigravity", externalSessionId: undefined },
        existingAntigravityAgent,
      ),
      "8a53e01a-4603-4ee6-9cd7-c7f7b75661ec",
    );

    // Watchdog Codex'e devredip externalSessionId: null yaptığında ASLA Antigravity ID'sine düşmez
    assert.equal(
      resolveCompatibleResumeSessionId(
        { targetType: "cli", targetId: "codex", externalSessionId: null },
        existingAntigravityAgent,
      ),
      null,
    );

    // Kanal uyuşmuyorsa externalSessionId undefined veya eski değerle kopyalanmış olsa bile reddedilir
    assert.equal(
      resolveCompatibleResumeSessionId(
        { targetType: "cli", targetId: "codex", externalSessionId: undefined },
        existingAntigravityAgent,
      ),
      null,
    );
    assert.equal(
      resolveCompatibleResumeSessionId(
        {
          targetType: "cli",
          targetId: "codex",
          externalSessionId: "8a53e01a-4603-4ee6-9cd7-c7f7b75661ec",
        },
        existingAntigravityAgent,
      ),
      null,
    );
  });

  it("quality gate catches blocked_output (read-only sandbox) and watchdog reassigns to writable target", async () => {
    mockResponder = async (_messages, model) => {
      if (model === "blocked-model") {
        return { chunks: ["Salt-okunur sandbox nedeniyle dosya oluşturup düzenleyemem."] };
      }
      if (model === "manager-model") {
        return {
          chunks: [
            JSON.stringify({
              action: "cancel_and_reassign",
              reason: "Yazma izni olmayan kanaldan yazma yetkili kanala devredildi.",
              revisedInstruction: "Dosyaları yazma yetkili modelle oluştur.",
              newTargetType: "model",
              newTargetId: providerId,
              newProviderId: providerId,
              newModel: "writable-model",
            }),
          ],
        };
      }
      if (model === "writable-model") {
        return { chunks: ["Dosyalar yazıldı ve doğrulandı."] };
      }
      return { chunks: ["ok"] };
    };

    const plan = makePlan(providerId, "Salt okunur engel kurtarma", [
      {
        id: "blk-1",
        name: "Kodlayıcı",
        instruction: "Yeni modülü yaz",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "blocked-model",
        targetLabel: "Blocked Model",
        reason: "İlk deneme",
        score: 0.8,
        recommendedKey: `model:${providerId}:blocked-model`,
      },
    ]);

    const events: OrchestrationEvent[] = [];
    await executeOrchestrationGraph(
      db,
      {
        runId: "reg-blocked-recovery",
        plan,
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
      },
      async (ev) => {
        events.push(ev);
      },
    );

    assert.ok(
      events.some(
        (e) => e.type === "manager_supervision" && e.action === "cancel_and_reassign",
      ),
    );
    assert.ok(
      events.some(
        (e) => e.type === "step_reassigned" && e.step.model === "writable-model" && e.attempt === 2,
      ),
    );
    const done = events.find((e) => e.type === "orchestration_done");
    assert.ok(done && done.type === "orchestration_done");
    assert.equal(done.status, "completed");
    assert.equal(done.finalOutput, "Dosyalar yazıldı ve doğrulandı.");
  });

  it("recovers automatically from step_error via watchdog cancel_and_reassign", async () => {
    mockResponder = async (_messages, model) => {
      if (model === "broken-model") {
        return { status: 500, chunks: ["Upstream model 500 error"] };
      }
      if (model === "manager-model") {
        return {
          chunks: [
            JSON.stringify({
              action: "cancel_and_reassign",
              reason: "500 hatası veren model yedek modele devredildi.",
              revisedInstruction: "Görevi yedek modelle tamamla.",
              newTargetType: "model",
              newTargetId: providerId,
              newProviderId: providerId,
              newModel: "backup-model",
            }),
          ],
        };
      }
      if (model === "backup-model") {
        return { chunks: ["Yedek model başarıyla tamamladı."] };
      }
      return { chunks: ["ok"] };
    };

    const plan = makePlan(providerId, "Hata kurtarma testi", [
      {
        id: "err-1",
        name: "İşçi",
        instruction: "Çalış",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "broken-model",
        targetLabel: "Broken Model",
        reason: "İlk",
        score: 0.8,
        recommendedKey: `model:${providerId}:broken-model`,
      },
    ]);

    const events: OrchestrationEvent[] = [];
    await executeOrchestrationGraph(
      db,
      {
        runId: "reg-error-recovery",
        plan,
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
      },
      async (ev) => {
        events.push(ev);
      },
    );

    assert.ok(events.some((e) => e.type === "step_reassigned" && e.step.model === "backup-model"));
    const done = events.find((e) => e.type === "orchestration_done");
    assert.ok(done && done.type === "orchestration_done");
    assert.equal(done.status, "completed");
    assert.equal(done.finalOutput, "Yedek model başarıyla tamamladı.");
  });

  it("supports multi-round [[SUBAGENT:...]] + [[CONTINUE_SUBAGENT:...]] live continuation", async () => {
    let leadRound = 0;
    mockResponder = async (messages) => {
      const prompt = messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
      if (prompt.includes("Testleri de ekle") && !prompt.includes("Önceki delegasyon kararın")) {
        return { chunks: ["Kod + birim testleri eksiksiz eklendi."] };
      }
      if (prompt.includes("Modülü yaz") && !prompt.includes("Önceki delegasyon kararın")) {
        return { chunks: ["Modül yazıldı ama test eksik."] };
      }
      if (leadRound === 0) {
        leadRound += 1;
        return {
          chunks: ['[[SUBAGENT: {"name":"Kod Uzmanı","instruction":"Modülü yaz"}]]'],
        };
      }
      if (leadRound === 1) {
        leadRound += 1;
        assert.ok(prompt.includes("Modül yazıldı ama test eksik."));
        return {
          chunks: [
            '[[CONTINUE_SUBAGENT: {"name":"Kod Uzmanı","instruction":"Testleri de ekle"}]]',
          ],
        };
      }
      assert.ok(prompt.includes("Kod + birim testleri eksiksiz eklendi."));
      return { chunks: ["Çok turlu alt ajan sentezi tamam."] };
    };

    const plan = makePlan(providerId, "Çok turlu alt ajan devam testi", [
      {
        id: "lead-cont",
        name: "Baş Lider",
        instruction: "Alt ajan oluştur ve eksikse devam ettir",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "lead-model",
        targetLabel: "Lead Model",
        reason: "Ana",
        score: 0.9,
        recommendedKey: `model:${providerId}:lead-model`,
      },
    ]);

    const events: OrchestrationEvent[] = [];
    await executeOrchestrationGraph(
      db,
      {
        runId: "reg-continue-subagent",
        plan,
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
      },
      async (ev) => {
        events.push(ev);
      },
    );

    assert.ok(events.some((e) => e.type === "subagent_spawned" && e.step.name === "Kod Uzmanı"));
    assert.ok(
      events.some(
        (e) =>
          e.type === "subagent_continued" &&
          e.turn === 2 &&
          e.instruction === "Testleri de ekle",
      ),
    );
    const done = events.find((e) => e.type === "orchestration_done");
    assert.ok(done && done.type === "orchestration_done");
    assert.equal(done.status, "completed");
    assert.equal(done.finalOutput, "Çok turlu alt ajan sentezi tamam.");
  });

  it("supports single-step cancellation without killing sibling parallel step", async () => {
    const runId = "reg-single-step-cancel";
    let releaseSibling!: () => void;
    const bothStarted = new Promise<void>((resolve) => {
      let started = 0;
      mockResponder = async (_messages, model) => {
        started += 1;
        if (started === 2) resolve();
        if (model === "parallel-a") {
          await new Promise<void>((r) => setTimeout(r, 4000));
          return { chunks: ["A bitmemeli"] };
        }
        await new Promise<void>((r) => {
          releaseSibling = r;
        });
        return { chunks: ["B başarıyla bitti."] };
      };
    });

    const plan = makePlan(providerId, "Tekil adım durdurma", [
      {
        id: "pa",
        name: "Paralel A",
        instruction: "Uzun iş A",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "parallel-a",
        targetLabel: "A",
        reason: "P1",
        score: 0.9,
        recommendedKey: `model:${providerId}:parallel-a`,
      },
      {
        id: "pb",
        name: "Paralel B",
        instruction: "İş B",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "parallel-b",
        targetLabel: "B",
        reason: "P2",
        score: 0.9,
        recommendedKey: `model:${providerId}:parallel-b`,
      },
    ]);
    // Açık bağımlılık yok ama ikisinin paralel olması için isSubAgent veya explicit empty dependsOn
    plan.steps[0].isSubAgent = true;
    plan.steps[1].isSubAgent = true;

    const events: OrchestrationEvent[] = [];
    const runPromise = executeOrchestrationGraph(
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

    await bothStarted;
    assert.equal(cancelOrchestrationStep(runId, 0), true);
    releaseSibling();
    await runPromise;

    assert.ok(events.some((e) => e.type === "step_stopped" && e.stepIndex === 0));
    assert.ok(
      events.some(
        (e) => e.type === "step_done" && e.stepIndex === 1 && e.output === "B başarıyla bitti.",
      ),
    );
  });

  it("supports live steer_step interrupting running step and restarting with revised instruction", async () => {
    const runId = "reg-live-steer";
    let firstAttempt = true;
    const firstAttemptStarted = new Promise<void>((resolve) => {
      mockResponder = async (messages, model) => {
        const prompt = messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
        if (model === "manager-model") {
          return {
            chunks: [
              JSON.stringify({
                action: "steer_step",
                reply: "Adım yeni yönergeyle yeniden başlatılıyor.",
                targetStepIndex: 0,
                revisedInstruction: "Sadece TypeScript şeması üret",
              }),
            ],
          };
        }
        if (model === "steer-model" && firstAttempt) {
          firstAttempt = false;
          resolve();
          await new Promise<void>((r) => setTimeout(r, 5000));
          return { chunks: ["eski"] };
        }
        assert.ok(prompt.includes("Sadece TypeScript şeması üret"));
        return { chunks: ["Yeni yönlendirilmiş TS şeması hazır."] };
      };
    });

    const plan = makePlan(providerId, "Canlı yönlendirme testi", [
      {
        id: "st-1",
        name: "Tasarımcı",
        instruction: "Genel tasarım yap",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "steer-model",
        targetLabel: "Steer Model",
        reason: "Ana",
        score: 0.9,
        recommendedKey: `model:${providerId}:steer-model`,
      },
    ]);

    const events: OrchestrationEvent[] = [];
    const runPromise = executeOrchestrationGraph(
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

    await firstAttemptStarted;
    const res = await sendMessageToActiveRun(runId, "Sadece TypeScript şeması üret");
    assert.equal(res?.action, "steer_step");
    await runPromise;

    assert.ok(events.some((e) => e.type === "step_reassigned" && e.stepIndex === 0));
    const done = events.find((e) => e.type === "orchestration_done");
    assert.ok(done && done.type === "orchestration_done");
    assert.equal(done.status, "completed");
    assert.equal(done.finalOutput, "Yeni yönlendirilmiş TS şeması hazır.");
  });

  it("supports detached run disconnect + seq-based replay without losing or duplicating events", async () => {
    mockResponder = async () => ({ chunks: ["Parça 1 ", "Parça 2 ", "Bitti."] });
    const plan = makePlan(providerId, "SSE replay testi", [
      {
        id: "rp-1",
        name: "Replay Ajanı",
        instruction: "Çıktı üret",
        targetType: "model",
        targetId: providerId,
        providerId,
        model: "replay-model",
        targetLabel: "Replay Model",
        reason: "Test",
        score: 0.9,
        recommendedKey: `model:${providerId}:replay-model`,
      },
    ]);

    const rec = startDetachedOrchestration(db, {
      studioSessionId: "session-replay-1",
      plan,
      workspaceDir: tmpDir,
      notifyOnDone: false,
    });

    // İlk abone ilk 2 olayı alıp kopsun
    const firstBatch: number[] = [];
    const sub1 = subscribeToDetachedRun(rec, 0, (entry) => {
      firstBatch.push(entry.seq);
      if (firstBatch.length >= 2) {
        sub1.unsubscribe();
      }
    });
    await sub1.done;
    const lastSeenSeq = firstBatch[firstBatch.length - 1] ?? 0;

    // İkinci abone `afterSeq = lastSeenSeq` ile yeniden bağlanıp bitişe kadar dinlesin
    const secondBatch: Array<{ seq: number; type: string }> = [];
    const sub2 = subscribeToDetachedRun(rec, lastSeenSeq, (entry) => {
      secondBatch.push({ seq: entry.seq, type: entry.event.type });
    });
    await sub2.done;

    assert.ok(secondBatch.length > 0);
    assert.ok(secondBatch.every((e) => e.seq > lastSeenSeq), "Replay must not duplicate earlier seqs");
    assert.ok(secondBatch.some((e) => e.type === "orchestration_done"));
  });

  it("cancels team workflow cleanly via cancelWorkflowRun while parallel specialists are active", async () => {
    let activeRunId = "";
    const specialistsStarted = new Promise<void>((resolve) => {
      let count = 0;
      mockResponder = async (_messages, model) => {
        if (model === "team-mgr") {
          return {
            chunks: [
              JSON.stringify({
                tasks: [
                  { specialist: "Uzman 1", prompt: "İş 1" },
                  { specialist: "Uzman 2", prompt: "İş 2" },
                ],
              }),
            ],
          };
        }
        count += 1;
        if (count === 2) resolve();
        await new Promise<void>((r) => setTimeout(r, 5000));
        return { chunks: ["bitmemeli"] };
      };
    });

    const wf = createWorkflow(db, {
      name: "İptal Edilecek Takım",
      mode: "team",
      steps: [
        { name: "Yönetici", instruction: "Böl", targetType: "model", providerId, model: "team-mgr" },
        { name: "Uzman 1", instruction: "U1", targetType: "model", providerId, model: "team-s1" },
        { name: "Uzman 2", instruction: "U2", targetType: "model", providerId, model: "team-s2" },
      ],
    });

    const events: WorkflowRunEvent[] = [];
    const runPromise = runWorkflowWithLangGraph(
      db,
      wf,
      {
        input: "Takım iptal görevi",
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
        fallbackModel: null,
      },
      async (ev) => {
        if (ev.type === "run_start") activeRunId = ev.runId;
        events.push(ev);
      },
    );

    await specialistsStarted;
    assert.ok(activeRunId);
    assert.equal(cancelWorkflowRun(db, activeRunId), true);
    await runPromise;

    const detail = getWorkflowRun(db, activeRunId);
    assert.equal(detail?.run.status, "cancelled");
    assert.ok(events.some((e) => e.type === "run_done" && e.status === "cancelled"));
  });

  it("passes full live HTTP + SSE server smoke test (workflows, orchestrator, HITL approval, checkpoints)", async () => {
    mockResponder = async () => ({ chunks: ["HTTP E2E ", "başarılı!"] });

    const port = await getFreePort();
    const e2eDbPath = join(tmpDir, "http-e2e.db");
    const serverUrl = `http://127.0.0.1:${port}`;

    // Hono sunucusunu gerçek child process olarak başlat
    const child: ChildProcess = spawn(
      process.execPath,
      ["--import", "tsx", "server/src/index.ts"],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          MAR_PORT: String(port),
          MAR_HOST: "127.0.0.1",
          MAR_DB_PATH: e2eDbPath,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    try {
      // Sunucu hazır olana kadar /health bekle
      let healthy = false;
      for (let i = 0; i < 40; i++) {
        try {
          const res = await fetch(`${serverUrl}/health`);
          if (res.ok) {
            healthy = true;
            break;
          }
        } catch {
          // henüz dinlemiyor
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.equal(healthy, true, "Live Hono server failed to become healthy");

      // 1) Mock provider oluştur
      const provRes = await fetch(`${serverUrl}/providers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "E2E Mock Provider",
          kind: "openai-compatible",
          baseUrl: mockBaseUrl,
        }),
      });
      assert.equal(provRes.status, 201);
      const { provider } = (await provRes.json()) as { provider: { id: string } };

      // 2) Workflow oluştur, SSE üzerinden çalıştır, checkpoint'leri sorgula
      const wfRes = await fetch(`${serverUrl}/workflows`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "E2E Sıralı Akış",
          mode: "sequential",
          steps: [
            {
              name: "Adım 1",
              instruction: "Özetle",
              targetType: "model",
              providerId: provider.id,
              model: "e2e-model",
            },
          ],
        }),
      });
      assert.equal(wfRes.status, 201);
      const { workflow } = (await wfRes.json()) as { workflow: { id: string } };

      const wfRunRes = await fetch(`${serverUrl}/workflows/${workflow.id}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: "Canlı HTTP testi", workspaceDir: tmpDir }),
      });
      assert.equal(wfRunRes.status, 200);
      const wfEvents = await readSseJsonEvents(wfRunRes);
      const wfStart = wfEvents.find((e) => e.type === "run_start");
      const wfDone = wfEvents.find((e) => e.type === "run_done");
      assert.ok(wfStart && typeof wfStart.runId === "string");
      assert.equal(wfDone?.status, "completed");

      const wfCpRes = await fetch(`${serverUrl}/workflow-runs/${wfStart.runId}/checkpoints`);
      assert.equal(wfCpRes.status, 200);
      const wfCpBody = (await wfCpRes.json()) as { checkpoints: unknown[] };
      assert.ok(wfCpBody.checkpoints.length >= 2);

      // 3) Orchestrator execute + canlı HITL interrupt/approval + checkpoints
      const orchPlan = makePlan(provider.id, "HTTP Orchestrator + HITL testi", [
        {
          id: "e2e-step-1",
          name: "E2E Ajan",
          instruction: "Sonucu üret",
          targetType: "model",
          targetId: provider.id,
          providerId: provider.id,
          model: "e2e-model",
          targetLabel: "E2E Model",
          reason: "Test",
          score: 0.9,
          recommendedKey: `model:${provider.id}:e2e-model`,
        },
      ]);
      orchPlan.managerActions = [
        {
          id: "e2e-act-1",
          type: "open_new_chat",
          title: "HTTP Onaylı Sohbet",
          reason: "E2E HITL",
        },
      ];

      const execPromise = fetch(`${serverUrl}/orchestrator/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studioSessionId: "e2e-session-1",
          workspaceDir: tmpDir,
          plan: orchPlan,
        }),
      });

      // Bekleyen onay DB + memory'de görünene kadar poll et, ardından POST /approvals/:id ile onayla
      let approvalId: string | null = null;
      for (let i = 0; i < 40; i++) {
        const pendRes = await fetch(`${serverUrl}/approvals/pending`);
        const pendJson = (await pendRes.json()) as { approvals: Array<{ id: string }> };
        if (pendJson.approvals.length > 0) {
          approvalId = pendJson.approvals[0].id;
          break;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(approvalId, "Expected pending HITL approval from /approvals/pending");

      const intrRes = await fetch(`${serverUrl}/orchestrator/runs/interrupted`);
      assert.equal(intrRes.status, 200);
      const intrJson = (await intrRes.json()) as { runs: Array<{ runId: string }> };
      assert.ok(intrJson.runs.length >= 1, "Expected interrupted run in /orchestrator/runs/interrupted");
      const orchRunId = intrJson.runs[0].runId;

      const approveRes = await fetch(`${serverUrl}/approvals/${approvalId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approved: true }),
      });
      assert.equal(approveRes.status, 200);

      const execRes = await execPromise;
      assert.equal(execRes.status, 200);
      const orchEvents = await readSseJsonEvents(execRes);
      assert.ok(orchEvents.some((e) => e.type === "manager_action_approval"));
      assert.ok(
        orchEvents.some((e) => e.type === "manager_action_result" && e.approved === true && e.ok === true),
      );
      const orchDone = orchEvents.find((e) => e.type === "orchestration_done");
      assert.equal(orchDone?.status, "completed");
      assert.equal(orchDone?.finalOutput, "HTTP E2E başarılı!");

      const orchCpRes = await fetch(`${serverUrl}/orchestrator/runs/${orchRunId}/checkpoints`);
      assert.equal(orchCpRes.status, 200);
      const orchCpJson = (await orchCpRes.json()) as { checkpoints: unknown[] };
      assert.ok(orchCpJson.checkpoints.length >= 3);
    } finally {
      child.kill();
    }
  });
});
