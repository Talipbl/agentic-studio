import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { createAgent, getAgent } from "../agents.ts";
import { resolveApproval } from "../approvals.ts";
import { openDatabase, type AppDatabase } from "../db.ts";
import type { ManagerAction, OrchestrationEvent, OrchestratorPlan } from "../orchestrator.ts";
import { startDetachedOrchestrationResume, subscribeToDetachedRun } from "../run-bus.ts";
import {
  findInterruptedRunByApprovalId,
  getPersistedOrchestrationRun,
  listPersistedPendingApprovals,
} from "./hitl-store.ts";
import { executeOrchestrationGraph } from "./orchestrator-graph.ts";

function startMockOpenAiServer(): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "hitl-model" }] }));
        return;
      }
      if (req.method !== "POST" || req.url !== "/chat/completions") {
        res.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        const payload = JSON.stringify({
          choices: [{ delta: { content: "HITL sonrası adım tamamlandı." } }],
        });
        res.write(`data: ${payload}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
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

function makePlanWithActions(
  providerId: string,
  actions: ManagerAction[],
  withStep: boolean,
): OrchestratorPlan {
  return {
    planId: `hitl-plan-${Math.random().toString(36).slice(2, 10)}`,
    task: "HITL onay testi",
    domain: "general",
    domainLabel: "Genel",
    decidedBy: "manager_auto",
    presetName: null,
    reasoning: "Yönetici aksiyonu test planı",
    managerActions: actions,
    steps: withStep
      ? [
          {
            id: "hitl-step-1",
            name: "Sonraki Adım",
            instruction: "Onay sonrası görevi tamamla",
            targetType: "model",
            targetId: providerId,
            providerId,
            model: "hitl-model",
            targetLabel: "HITL Model",
            reason: "Test",
            score: 0.9,
            recommendedKey: `model:${providerId}:hitl-model`,
          },
        ]
      : [],
    relevantProfiles: [],
    managerMode: "explicit",
    managerProviderId: providerId,
    managerModel: "hitl-model",
    managerLabel: "Mock Manager",
  };
}

describe("LangGraph Faz 3 (HITL interrupt() + Command({ resume }) + Restart Recovery)", () => {
  let tmpDir: string;
  let dbPath: string;
  let db: AppDatabase;
  let mockServer: Server;
  let baseUrl: string;
  const providerId = "mock-hitl-provider";

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "mar-lg-hitl-test-"));
    dbPath = join(tmpDir, "hitl.db");
    db = openDatabase(dbPath);

    const started = await startMockOpenAiServer();
    mockServer = started.server;
    baseUrl = started.baseUrl;

    db.prepare(
      `INSERT INTO providers (id, name, kind, base_url, enabled)
       VALUES (?, ?, 'openai-compatible', ?, 1)`,
    ).run(providerId, "Mock HITL OpenAI", baseUrl);
  });

  after(async () => {
    mockServer.closeAllConnections();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    try {
      db.close();
    } catch {
      // already closed
    }
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("pauses on interrupt(), resumes in-band with Command({ resume }) on approval, and continues to DAG step", async () => {
    const plan = makePlanWithActions(
      providerId,
      [
        {
          id: "act-chat-1",
          type: "open_new_chat",
          title: "Canlı Onaylı Sohbet",
          reason: "Yeni çalışma bağlamı aç",
        },
      ],
      true,
    );

    const events: OrchestrationEvent[] = [];
    const runId = "hitl-live-approve-1";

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
        if (ev.type === "manager_action_approval") {
          // İstemcinin POST /approvals/:id çağrısını simüle et
          queueMicrotask(() => {
            const resolved = resolveApproval(ev.approvalId, true);
            assert.equal(resolved, true);
          });
        }
      },
    );

    const actionResult = events.find((e) => e.type === "manager_action_result");
    assert.ok(actionResult && actionResult.type === "manager_action_result");
    assert.equal(actionResult.approved, true);
    assert.equal(actionResult.ok, true);
    assert.ok(actionResult.createdChatId);

    const chatRow = db
      .prepare("SELECT title FROM chats WHERE id = ?")
      .get(actionResult.createdChatId) as { title: string } | undefined;
    assert.equal(chatRow?.title, "Canlı Onaylı Sohbet");

    const done = events.find((e) => e.type === "orchestration_done");
    assert.ok(done && done.type === "orchestration_done");
    assert.equal(done.status, "completed");
    assert.equal(done.finalOutput, "HITL sonrası adım tamamlandı.");

    const persisted = getPersistedOrchestrationRun(db, runId);
    assert.equal(persisted?.status, "completed");
    assert.equal(persisted?.pendingApprovalId, null);
  });

  it("respects user rejection without mutating agent instructions", async () => {
    const agent = createAgent(db, {
      name: "Korumalı Ajan",
      role: "Test",
      systemPrompt: "Orijinal talimat",
    });

    const plan = makePlanWithActions(
      providerId,
      [
        {
          id: "act-reject-1",
          type: "update_agent_instructions",
          agentId: agent.id,
          agentName: agent.name,
          currentSystemPrompt: agent.systemPrompt,
          newSystemPrompt: "Değişmemesi gereken talimat",
          reason: "Test reddi",
        },
      ],
      false,
    );

    const events: OrchestrationEvent[] = [];
    await executeOrchestrationGraph(
      db,
      {
        runId: "hitl-live-reject-1",
        plan,
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
      },
      async (ev) => {
        events.push(ev);
        if (ev.type === "manager_action_approval") {
          queueMicrotask(() => {
            resolveApproval(ev.approvalId, false);
          });
        }
      },
    );

    const result = events.find((e) => e.type === "manager_action_result");
    assert.ok(result && result.type === "manager_action_result");
    assert.equal(result.approved, false);
    assert.equal(result.ok, false);

    const refreshed = getAgent(db, agent.id);
    assert.equal(refreshed?.systemPrompt, "Orijinal talimat");
  });

  it("handles multiple sequential managerActions with separate interrupts and zero duplicate side effects", async () => {
    const plan = makePlanWithActions(
      providerId,
      [
        {
          id: "multi-1",
          type: "open_new_chat",
          title: "İlk Aksiyon Sohbeti",
          reason: "Birinci",
        },
        {
          id: "multi-2",
          type: "open_new_chat",
          title: "İkinci Aksiyon Sohbeti",
          reason: "İkinci",
        },
      ],
      false,
    );

    const events: OrchestrationEvent[] = [];
    let approvalCalls = 0;

    await executeOrchestrationGraph(
      db,
      {
        runId: "hitl-multi-actions-1",
        plan,
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
      },
      async (ev) => {
        events.push(ev);
        if (ev.type === "manager_action_approval") {
          approvalCalls += 1;
          const approveThis = approvalCalls === 1;
          queueMicrotask(() => {
            resolveApproval(ev.approvalId, approveThis);
          });
        }
      },
    );

    assert.equal(approvalCalls, 2);
    const results = events.filter((e) => e.type === "manager_action_result");
    assert.equal(results.length, 2);
    assert.equal(results[0].type === "manager_action_result" && results[0].approved, true);
    assert.equal(results[1].type === "manager_action_result" && results[1].approved, false);

    // İlk sohbet tam 1 kez oluşturulmuş olmalı (ikinci interrupt'ta tekrar çalışmamalı!)
    const rows = db
      .prepare("SELECT id FROM chats WHERE title = ?")
      .all("İlk Aksiyon Sohbeti") as Array<{ id: string }>;
    assert.equal(rows.length, 1);
  });

  it("survives full DB close/reopen (server restart) and resumes interrupted run from SQLite checkpoint", async () => {
    const runId = "hitl-restart-recovery-1";
    const plan = makePlanWithActions(
      providerId,
      [
        {
          id: "restart-chat-1",
          type: "open_new_chat",
          title: "Restart Sonrası Sohbet",
          reason: "Restart dayanıklılığı",
        },
      ],
      true,
    );

    // 1) İlk çalıştırma interrupt() noktasında duraklayıp çıkar (sunucu kapanışı simülasyonu)
    const phase1Events: OrchestrationEvent[] = [];
    await executeOrchestrationGraph(
      db,
      {
        runId,
        studioSessionId: "session-restart-1",
        plan,
        workspaceDir: tmpDir,
        signal: new AbortController().signal,
        detachOnInterrupt: true,
      },
      async (ev) => {
        phase1Events.push(ev);
      },
    );

    const approvalEvent = phase1Events.find((e) => e.type === "manager_action_approval");
    assert.ok(approvalEvent && approvalEvent.type === "manager_action_approval");
    assert.equal(
      phase1Events.some((e) => e.type === "orchestration_done"),
      false,
      "Interrupted run should not emit orchestration_done yet",
    );

    // 2) Veritabanını kapat ve sıfırdan yeni handle ile aç (tam sunucu restartı)
    db.close();
    db = openDatabase(dbPath);

    const pendingViews = listPersistedPendingApprovals(db);
    assert.ok(
      pendingViews.some((p) => p.id === approvalEvent.approvalId),
      "Persisted pending approval must survive server restart",
    );

    const interruptedRun = findInterruptedRunByApprovalId(db, approvalEvent.approvalId);
    assert.ok(interruptedRun);
    assert.equal(interruptedRun.runId, runId);

    // 3) Restart sonrası detached resume başlat (POST /approvals/:id veya POST /orchestrator/runs/:runId/resume)
    const rec = startDetachedOrchestrationResume(db, runId, {
      approved: true,
      notifyOnDone: false,
    });
    assert.ok(rec);

    const phase2Events: OrchestrationEvent[] = [];
    const sub = subscribeToDetachedRun(rec, 0, (entry) => {
      phase2Events.push(entry.event);
    });
    await sub.done;

    const actionRes = phase2Events.find((e) => e.type === "manager_action_result");
    assert.ok(actionRes && actionRes.type === "manager_action_result");
    assert.equal(actionRes.approved, true);
    assert.equal(actionRes.ok, true);

    const chatRows = db
      .prepare("SELECT id FROM chats WHERE title = ?")
      .all("Restart Sonrası Sohbet") as Array<{ id: string }>;
    assert.equal(chatRows.length, 1);

    const done = phase2Events.find((e) => e.type === "orchestration_done");
    assert.ok(done && done.type === "orchestration_done");
    assert.equal(done.status, "completed");
    assert.equal(done.finalOutput, "HITL sonrası adım tamamlandı.");

    const finalRecord = getPersistedOrchestrationRun(db, runId);
    assert.equal(finalRecord?.status, "completed");
    assert.equal(finalRecord?.pendingApprovalId, null);
  });
});
