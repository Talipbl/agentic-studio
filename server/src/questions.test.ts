import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { openDatabase, type AppDatabase } from "./db.ts";
import {
  answerQuestion,
  askUser,
  cancelQuestion,
  clearQuestionsForTest,
  initQuestionsStore,
  listPendingQuestions,
  normalizeQuestionArgs,
  type PendingQuestionView,
} from "./questions.ts";

describe("ask_user — kullanıcıya seçenekli soru", () => {
  let tmpDir: string;
  let db: AppDatabase;

  before(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "mar-ask-user-test-"));
    db = openDatabase(join(tmpDir, "test.db"));
  });

  after(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    clearQuestionsForTest();
    db.prepare("DELETE FROM pending_questions").run();
  });

  it("argümanları doğrular, seçenekleri sınırlar ve tekilleştirir", () => {
    assert.ok("error" in normalizeQuestionArgs({}));
    assert.ok("error" in normalizeQuestionArgs({ question: "  " }));
    assert.ok("error" in normalizeQuestionArgs({ question: "Hangisi?", options: [], allowFreeText: false }));

    const many = Array.from({ length: 8 }, (_, i) => ({ id: "same", label: `Seçenek ${i}` }));
    const ok = normalizeQuestionArgs({ question: "Hangisi?", options: many });
    assert.ok(!("error" in ok));
    assert.equal(ok.options.length, 1, "aynı id'li seçenekler tekilleştirilmeli");

    const distinct = Array.from({ length: 8 }, (_, i) => ({ label: `Seçenek ${i}` }));
    const capped = normalizeQuestionArgs({ question: "Hangisi?", options: distinct });
    assert.ok(!("error" in capped));
    assert.equal(capped.options.length, 5, "en fazla 5 seçenek");
    assert.equal(capped.allowFreeText, true, "serbest metin varsayılan olarak açık");
  });

  it("kullanıcı seçtiğinde sonucu araç çıktısı olarak döndürür ve kaydı kapatır", async () => {
    let published: PendingQuestionView | null = null;
    const promise = askUser({
      db,
      chatId: "chat-1",
      agentId: "builtin-asistan",
      agentName: "Asistan",
      args: {
        question: "Hangi yöntemi kullanalım?",
        options: [
          { id: "fast", label: "Hızlı" },
          { id: "safe", label: "Güvenli" },
        ],
      },
      onQuestion: (view) => {
        published = view;
      },
    });

    assert.ok(published, "soru arayüze yayınlanmalı");
    const view = published as PendingQuestionView;
    assert.equal(listPendingQuestions(db, { chatId: "chat-1" }).length, 1);

    const answered = answerQuestion(db, view.id, { optionId: "safe" });
    assert.equal(answered.ok, true);

    const outcome = await promise;
    assert.equal(outcome.ok, true);
    assert.match(outcome.output, /Güvenli/);
    assert.match(outcome.output, /id: safe/);

    const row = db.prepare("SELECT status, answer_option_id FROM pending_questions WHERE id = ?").get(view.id) as {
      status: string;
      answer_option_id: string;
    };
    assert.equal(row.status, "answered");
    assert.equal(row.answer_option_id, "safe");
    assert.equal(listPendingQuestions(db).length, 0);
  });

  it("geçersiz seçenek, boş yanıt ve yanlış kapsam reddedilir", async () => {
    let view: PendingQuestionView | null = null;
    const promise = askUser({
      db,
      chatId: "chat-2",
      agentId: null,
      agentName: "Asistan",
      args: { question: "Onaylıyor musun?", options: [{ id: "yes", label: "Evet" }], allowFreeText: false },
      onQuestion: (v) => {
        view = v;
      },
    });
    const id = (view as PendingQuestionView | null)?.id ?? "";

    assert.equal(answerQuestion(db, id, { optionId: "nope" }).ok, false);
    assert.equal(answerQuestion(db, id, {}).ok, false);
    assert.equal(answerQuestion(db, id, { text: "belki" }).ok, false, "serbest metin kapalıyken reddedilir");
    assert.equal(answerQuestion(db, "yok", { optionId: "yes" }).ok, false);

    assert.equal(answerQuestion(db, id, { optionId: "yes" }).ok, true);
    const outcome = await promise;
    assert.equal(outcome.ok, true);
    assert.match(outcome.output, /Evet/);
    assert.equal(answerQuestion(db, id, { optionId: "yes" }).ok, false, "yanıtlanmış soru tekrar yanıtlanamaz");
  });

  it("iptal edildiğinde bekleyen döngü çözülür ve sonuç başarısız olur", async () => {
    let view: PendingQuestionView | null = null;
    const promise = askUser({
      db,
      chatId: "chat-3",
      agentId: null,
      agentName: "Asistan",
      args: { question: "Devam?" },
      onQuestion: (v) => {
        view = v;
      },
    });
    const id = (view as PendingQuestionView | null)?.id ?? "";
    assert.equal(cancelQuestion(db, id).ok, true);
    const outcome = await promise;
    assert.equal(outcome.ok, false);
    assert.match(outcome.output, /iptal/);
    const row = db.prepare("SELECT status FROM pending_questions WHERE id = ?").get(id) as { status: string };
    assert.equal(row.status, "cancelled");
  });

  it("istek iptal sinyali ile kesildiğinde soru kapanır", async () => {
    const controller = new AbortController();
    let view: PendingQuestionView | null = null;
    const promise = askUser({
      db,
      chatId: "chat-4",
      agentId: null,
      agentName: "Asistan",
      args: { question: "Bekle?" },
      signal: controller.signal,
      onQuestion: (v) => {
        view = v;
      },
    });
    controller.abort();
    const outcome = await promise;
    assert.equal(outcome.ok, false);
    const id = (view as PendingQuestionView | null)?.id ?? "";
    const row = db.prepare("SELECT status FROM pending_questions WHERE id = ?").get(id) as { status: string };
    assert.equal(row.status, "cancelled");
  });

  it("zaman aşımında soru expired olur ve model varsayılan yaklaşımla devam etmeye yönlendirilir", async () => {
    let view: PendingQuestionView | null = null;
    const outcome = await askUser({
      db,
      chatId: "chat-5",
      agentId: null,
      agentName: "Asistan",
      args: { question: "Gecikmeli?" },
      timeoutMs: 20,
      onQuestion: (v) => {
        view = v;
      },
    });
    assert.equal(outcome.ok, false);
    assert.match(outcome.output, /zaman aşımı/);
    const id = (view as PendingQuestionView | null)?.id ?? "";
    const row = db.prepare("SELECT status FROM pending_questions WHERE id = ?").get(id) as { status: string };
    assert.equal(row.status, "expired");
  });

  it("birden fazla soru birbirini bloklamaz", async () => {
    const views: PendingQuestionView[] = [];
    const first = askUser({
      db,
      chatId: "chat-6",
      agentId: null,
      agentName: "A",
      args: { question: "Birinci?" },
      onQuestion: (v) => views.push(v),
    });
    const second = askUser({
      db,
      chatId: "chat-6",
      agentId: null,
      agentName: "B",
      args: { question: "İkinci?" },
      onQuestion: (v) => views.push(v),
    });
    assert.equal(listPendingQuestions(db, { chatId: "chat-6" }).length, 2);

    answerQuestion(db, views[1].id, { text: "ikinciye yanıt" });
    const secondOutcome = await second;
    assert.match(secondOutcome.output, /ikinciye yanıt/);
    assert.equal(listPendingQuestions(db, { chatId: "chat-6" }).length, 1, "birinci soru hâlâ bekliyor");

    answerQuestion(db, views[0].id, { text: "birinciye yanıt" });
    const firstOutcome = await first;
    assert.match(firstOutcome.output, /birinciye yanıt/);
  });

  it("yeniden başlatmada açık kalan sorular expired olarak kapatılır", () => {
    db.prepare(
      `INSERT INTO pending_questions (id, chat_id, agent_name, question, options_json, allow_free_text, status, expires_at)
       VALUES ('stale-1', 'chat-7', 'Asistan', 'Eski soru', '[]', 1, 'pending', datetime('now', '+1 hour'))`,
    ).run();
    const changed = initQuestionsStore(db);
    assert.equal(changed, 1);
    const row = db.prepare("SELECT status FROM pending_questions WHERE id = 'stale-1'").get() as { status: string };
    assert.equal(row.status, "expired");
    assert.equal(listPendingQuestions(db, { chatId: "chat-7" }).length, 0);
  });
});
