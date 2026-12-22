import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";

// Herhangi bir ajanın çalışma sırasında kullanıcıya seçenekli soru sorabilmesi.
// Soruyu soran araç döngüsü yalnızca kendi dalını bekler; diğer oturumlar bloklanmaz.

export const QUESTION_TIMEOUT_MS = 10 * 60_000;
export const MAX_QUESTION_OPTIONS = 5;

export type QuestionOption = { id: string; label: string; description?: string };

export type PendingQuestionView = {
  id: string;
  chatId: string | null;
  agentId: string | null;
  agentName: string;
  question: string;
  options: QuestionOption[];
  allowFreeText: boolean;
  status: "pending" | "answered" | "cancelled" | "expired";
  createdAt: string;
  expiresAt: string;
};

export type QuestionAnswer = {
  optionId: string | null;
  optionLabel: string | null;
  text: string | null;
};

type Waiter = {
  resolve: (answer: QuestionAnswer | null) => void;
  timer: ReturnType<typeof setTimeout>;
};

type QuestionRow = {
  id: string;
  chat_id: string | null;
  agent_id: string | null;
  agent_name: string;
  question: string;
  options_json: string;
  allow_free_text: number;
  status: string;
  expires_at: string;
  created_at: string;
};

const waiters = new Map<string, Waiter>();

function toView(row: QuestionRow): PendingQuestionView {
  let options: QuestionOption[] = [];
  try {
    const parsed = JSON.parse(row.options_json) as unknown;
    if (Array.isArray(parsed)) {
      options = parsed as QuestionOption[];
    }
  } catch {
    options = [];
  }
  return {
    id: row.id,
    chatId: row.chat_id,
    agentId: row.agent_id,
    agentName: row.agent_name,
    question: row.question,
    options,
    allowFreeText: Boolean(row.allow_free_text),
    status: row.status as PendingQuestionView["status"],
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

/**
 * Veritabanını bağlar. Sunucu yeniden başladığında bekleyen soruyu soran araç döngüsü
 * artık yaşamadığı için açık sorular `expired` olarak kapatılır (yanıt geri dönemez).
 */
export function initQuestionsStore(db: AppDatabase): number {
  const res = db
    .prepare(
      `UPDATE pending_questions
         SET status = 'expired', resolved_at = datetime('now')
       WHERE status = 'pending'`,
    )
    .run();
  return Number(res.changes ?? 0);
}

export function clearQuestionsForTest(): void {
  for (const w of waiters.values()) {
    clearTimeout(w.timer);
  }
  waiters.clear();
}

export type NormalizedQuestionArgs = {
  question: string;
  options: QuestionOption[];
  allowFreeText: boolean;
};

/** ask_user araç argümanlarını doğrular ve normalize eder. */
export function normalizeQuestionArgs(args: Record<string, unknown>): NormalizedQuestionArgs | { error: string } {
  const question = typeof args.question === "string" ? args.question.trim() : "";
  if (!question) {
    return { error: "ask_user: 'question' alanı zorunludur." };
  }
  const rawOptions = Array.isArray(args.options) ? args.options : [];
  const seen = new Set<string>();
  const options: QuestionOption[] = [];
  for (const raw of rawOptions) {
    if (!raw || typeof raw !== "object") continue;
    const o = raw as Record<string, unknown>;
    const label = typeof o.label === "string" ? o.label.trim() : "";
    if (!label) continue;
    const id = (typeof o.id === "string" && o.id.trim() ? o.id.trim() : `opt-${options.length + 1}`).slice(0, 40);
    if (seen.has(id)) continue;
    seen.add(id);
    const description = typeof o.description === "string" && o.description.trim() ? o.description.trim() : undefined;
    options.push({ id, label: label.slice(0, 160), ...(description ? { description: description.slice(0, 280) } : {}) });
    if (options.length >= MAX_QUESTION_OPTIONS) break;
  }
  const allowFreeText = args.allowFreeText === false ? false : true;
  if (options.length === 0 && !allowFreeText) {
    return { error: "ask_user: seçenek yoksa serbest metin yanıtı açık olmalıdır." };
  }
  return { question: question.slice(0, 1000), options, allowFreeText };
}

export function formatAnswerForModel(question: NormalizedQuestionArgs, answer: QuestionAnswer): string {
  const parts: string[] = [];
  if (answer.optionId && answer.optionLabel) {
    parts.push(`Seçilen seçenek: "${answer.optionLabel}" (id: ${answer.optionId})`);
  }
  if (answer.text && answer.text.trim()) {
    parts.push(`Kullanıcı notu: ${answer.text.trim()}`);
  }
  if (parts.length === 0) {
    parts.push("Kullanıcı yanıt vermedi.");
  }
  return `Kullanıcı yanıtı alındı. Soru: "${question.question}". ${parts.join(". ")}. Bu yanıta göre devam et.`;
}

export type AskUserResult = { ok: boolean; output: string; questionId: string | null };

/**
 * Soruyu kalıcılaştırır, `onQuestion` ile arayüze yayınlar ve yanıt/iptal/zaman aşımına kadar bekler.
 */
export function askUser(input: {
  db: AppDatabase;
  chatId: string | null;
  agentId: string | null;
  agentName: string;
  args: Record<string, unknown>;
  signal?: AbortSignal;
  timeoutMs?: number;
  onQuestion?: (view: PendingQuestionView) => void;
}): Promise<AskUserResult> {
  const normalized = normalizeQuestionArgs(input.args);
  if ("error" in normalized) {
    return Promise.resolve({ ok: false, output: normalized.error, questionId: null });
  }
  if (input.signal?.aborted) {
    return Promise.resolve({ ok: false, output: "İstek iptal edildi; soru sorulmadı.", questionId: null });
  }

  const id = randomUUID();
  const createdAt = new Date().toISOString();
  const timeoutMs = input.timeoutMs ?? QUESTION_TIMEOUT_MS;
  const expiresAt = new Date(Date.now() + timeoutMs).toISOString();

  input.db
    .prepare(
      `INSERT INTO pending_questions
         (id, chat_id, agent_id, agent_name, question, options_json, allow_free_text, status, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .run(
      id,
      input.chatId,
      input.agentId,
      input.agentName,
      normalized.question,
      JSON.stringify(normalized.options),
      normalized.allowFreeText ? 1 : 0,
      expiresAt,
      createdAt,
    );

  const view: PendingQuestionView = {
    id,
    chatId: input.chatId,
    agentId: input.agentId,
    agentName: input.agentName,
    question: normalized.question,
    options: normalized.options,
    allowFreeText: normalized.allowFreeText,
    status: "pending",
    createdAt,
    expiresAt,
  };

  return new Promise<AskUserResult>((resolve) => {
    const finish = (answer: QuestionAnswer | null, status: "answered" | "cancelled" | "expired") => {
      const entry = waiters.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      waiters.delete(id);
      input.db
        .prepare(
          `UPDATE pending_questions
             SET status = ?, answer_option_id = ?, answer_text = ?, resolved_at = datetime('now')
           WHERE id = ? AND status = 'pending'`,
        )
        .run(status, answer?.optionId ?? null, answer?.text ?? null, id);
      if (answer) {
        resolve({
          ok: true,
          output: formatAnswerForModel(normalized, answer),
          questionId: id,
        });
      } else if (status === "cancelled") {
        resolve({
          ok: false,
          output: "Kullanıcı soruyu iptal etti. Varsayılan güvenli yaklaşımla devam et veya işi durdur.",
          questionId: id,
        });
      } else {
        resolve({
          ok: false,
          output: "Kullanıcı zamanında yanıt vermedi (zaman aşımı). Varsayılan güvenli yaklaşımla devam et.",
          questionId: id,
        });
      }
    };

    const timer = setTimeout(() => finish(null, "expired"), timeoutMs);
    waiters.set(id, { resolve: (answer) => finish(answer, answer ? "answered" : "cancelled"), timer });

    input.signal?.addEventListener(
      "abort",
      () => {
        finish(null, "cancelled");
      },
      { once: true },
    );

    input.onQuestion?.(view);
  });
}

/** Kullanıcının seçimini uygular; bekleyen araç döngüsünü uyandırır. */
export function answerQuestion(
  db: AppDatabase,
  id: string,
  input: { optionId?: unknown; text?: unknown },
): { ok: true; status: "answered" } | { ok: false; error: string; status: number } {
  const row = db.prepare("SELECT * FROM pending_questions WHERE id = ?").get(id) as QuestionRow | undefined;
  if (!row) return { ok: false, error: "Soru bulunamadı.", status: 404 };
  if (row.status !== "pending") return { ok: false, error: "Bu soru zaten yanıtlanmış veya kapanmış.", status: 409 };

  const view = toView(row);
  const optionId = typeof input.optionId === "string" && input.optionId.trim() ? input.optionId.trim() : null;
  const text = typeof input.text === "string" && input.text.trim() ? input.text.trim().slice(0, 1000) : null;

  let optionLabel: string | null = null;
  if (optionId) {
    const match = view.options.find((o) => o.id === optionId);
    if (!match) return { ok: false, error: "Geçersiz seçenek.", status: 400 };
    optionLabel = match.label;
  }
  if (!optionId && !text) {
    return { ok: false, error: "Bir seçenek seçin veya bir not yazın.", status: 400 };
  }
  if (!optionId && !view.allowFreeText) {
    return { ok: false, error: "Bu soru yalnızca seçenekle yanıtlanabilir.", status: 400 };
  }

  const waiter = waiters.get(id);
  if (!waiter) {
    return { ok: false, error: "Sorunun bekleyen oturumu artık yok.", status: 410 };
  }
  waiter.resolve({ optionId, optionLabel, text });
  return { ok: true, status: "answered" };
}

export function cancelQuestion(db: AppDatabase, id: string): { ok: boolean; status: number; error?: string } {
  const row = db.prepare("SELECT status FROM pending_questions WHERE id = ?").get(id) as
    | { status: string }
    | undefined;
  if (!row) return { ok: false, status: 404, error: "Soru bulunamadı." };
  if (row.status !== "pending") return { ok: false, status: 409, error: "Bu soru zaten kapanmış." };
  const waiter = waiters.get(id);
  if (!waiter) {
    db.prepare(
      `UPDATE pending_questions SET status = 'cancelled', resolved_at = datetime('now') WHERE id = ? AND status = 'pending'`,
    ).run(id);
    return { ok: true, status: 200 };
  }
  waiter.resolve(null);
  return { ok: true, status: 200 };
}

export function listPendingQuestions(db: AppDatabase, opts?: { chatId?: string }): PendingQuestionView[] {
  const rows = opts?.chatId
    ? (db
        .prepare(
          `SELECT * FROM pending_questions WHERE status = 'pending' AND chat_id = ? ORDER BY created_at ASC`,
        )
        .all(opts.chatId) as QuestionRow[])
    : (db
        .prepare(`SELECT * FROM pending_questions WHERE status = 'pending' ORDER BY created_at ASC`)
        .all() as QuestionRow[]);
  // Yalnızca hâlâ canlı bir bekleyicisi olan sorular gerçekten yanıtlanabilir.
  return rows.map(toView).filter((q) => waiters.has(q.id));
}
