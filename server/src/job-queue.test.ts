import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { createAgent } from "./agents.ts";
import { createRecurringTask, runRecurringTaskNow } from "./assistant.ts";
import { openDatabase, type AppDatabase } from "./db.ts";
import {
  approveInboxItem,
  createInboxItem,
  deleteInboxItem,
  getInboxCountsByAgent,
  getInboxItem,
  listInboxItems,
} from "./employees.ts";
import {
  claimNextJob,
  completeJob,
  createJobRunner,
  enqueueJob,
  failJob,
  getJob,
  getJobStats,
  recoverStaleJobs,
  retryJob,
} from "./job-queue.ts";

describe("Dilim 4 — SQLite iş kuyruğu ve AI Employees rol iş kutusu", () => {
  let tmpDir: string;
  let db: AppDatabase;

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "mar-slice4-test-"));
    db = openDatabase(join(tmpDir, "test.db"));
  });

  after(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("claims jobs atomically by priority and does not double-claim", () => {
    const low = enqueueJob(db, { kind: "test_prio", payload: { n: 1 }, priority: 1 });
    const high = enqueueJob(db, { kind: "test_prio", payload: { n: 2 }, priority: 10 });

    const first = claimNextJob(db, ["test_prio"]);
    assert.equal(first?.id, high.id);
    assert.equal(first?.status, "running");
    assert.equal(first?.attempts, 1);

    const second = claimNextJob(db, ["test_prio"]);
    assert.equal(second?.id, low.id);

    const none = claimNextJob(db, ["test_prio"]);
    assert.equal(none, null);

    completeJob(db, high.id, { ok: true });
    completeJob(db, low.id, { ok: true });
    assert.equal(getJob(db, high.id)?.status, "completed");
  });

  it("retries failed jobs up to maxAttempts and supports manual retry", () => {
    const job = enqueueJob(db, { kind: "test_retry", payload: {}, maxAttempts: 2 });

    const c1 = claimNextJob(db, ["test_retry"]);
    assert.equal(c1?.id, job.id);
    assert.equal(c1?.attempts, 1);

    const afterFirstFail = failJob(db, job.id, "geçici hata", 0);
    assert.equal(afterFirstFail?.status, "queued", "attempts < maxAttempts re-queues");

    const c2 = claimNextJob(db, ["test_retry"]);
    assert.equal(c2?.id, job.id);
    assert.equal(c2?.attempts, 2);

    const afterSecondFail = failJob(db, job.id, "kalıcı hata", 0);
    assert.equal(afterSecondFail?.status, "failed", "attempts == maxAttempts marks failed");

    const retried = retryJob(db, job.id);
    assert.equal(retried?.status, "queued");
    assert.equal(retried?.attempts, 0);

    const c3 = claimNextJob(db, ["test_retry"]);
    assert.equal(c3?.id, job.id);
    completeJob(db, job.id, { recovered: true });
  });

  it("enforces maxConcurrency in createJobRunner", async () => {
    let runningNow = 0;
    let peakConcurrency = 0;
    let completed = 0;

    for (let i = 0; i < 6; i++) {
      enqueueJob(db, { kind: "test_conc", payload: { i } });
    }

    const runner = createJobRunner(
      db,
      {
        test_conc: async () => {
          runningNow += 1;
          peakConcurrency = Math.max(peakConcurrency, runningNow);
          await new Promise((r) => setTimeout(r, 25));
          runningNow -= 1;
          completed += 1;
          return { ok: true };
        },
      },
      { maxConcurrency: 2, pollIntervalMs: 0 },
    );

    runner.trigger();
    await runner.drain();
    runner.stop();

    assert.equal(completed, 6);
    assert.ok(peakConcurrency <= 2, `peakConcurrency (${peakConcurrency}) must not exceed 2`);
    assert.equal(peakConcurrency, 2, "should utilize available concurrency slots");
  });

  it("recovers stale running jobs on startup", () => {
    const job = enqueueJob(db, { kind: "test_stale", payload: {}, maxAttempts: 3 });
    const claimed = claimNextJob(db, ["test_stale"]);
    assert.equal(claimed?.status, "running");

    const recovered = recoverStaleJobs(db);
    assert.ok(recovered >= 1);
    assert.equal(getJob(db, job.id)?.status, "queued");

    const stats = getJobStats(db);
    assert.ok(stats.maxConcurrency >= 1);
  });

  it("manages role inbox items, exception approval, and recurring task targets", () => {
    const agent = createAgent(db, {
      name: "Güvenlik Analisti",
      role: "Denetçi",
      systemPrompt: "Kısa özetle.",
      tools: ["read_file"],
    });

    const item = createInboxItem(db, {
      agentId: agent.id,
      title: "Haftalık bağımlılık taraması",
      description: "npm audit çıktısını özetle",
      priority: "high",
      requiresApproval: true,
    });
    assert.equal(item.status, "needs_approval");

    const counts = getInboxCountsByAgent(db);
    assert.equal(counts[agent.id]?.needsApproval, 1);

    const approved = approveInboxItem(db, item.id, true);
    assert.equal(approved?.status, "pending");

    const recurring = createRecurringTask(db, {
      title: "Günlük kod sağlığı kontrolü",
      description: "Hataları listele",
      schedule: "daily",
      timeOfDay: "09:00",
      targetType: "role_inbox",
      targetAgentId: agent.id,
    });
    assert.equal(recurring.targetType, "role_inbox");
    assert.equal(recurring.targetAgentId, agent.id);

    const runRes = runRecurringTaskNow(db, recurring.id);
    assert.ok(runRes?.inboxItemId, "recurring task targeting role_inbox creates an inbox item");
    assert.ok(runRes?.jobId, "recurring task targeting role_inbox enqueues a job");
    assert.equal(getInboxItem(db, runRes!.inboxItemId!)?.sourceType, "recurring");

    const listed = listInboxItems(db, { agentId: agent.id });
    assert.equal(listed.length, 2);

    assert.equal(deleteInboxItem(db, item.id), true);
  });
});
