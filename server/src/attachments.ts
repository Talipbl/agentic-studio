import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { HttpError } from "./providers.ts";

// Sohbet mesajlarına eklenebilen görseller. Tür, dosya başlığındaki (magic bytes) imzadan doğrulanır;
// istemcinin bildirdiği MIME türüne güvenilmez.
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 4;
export const ALLOWED_IMAGE_MIME = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type ImageMime = (typeof ALLOWED_IMAGE_MIME)[number];

export type AttachmentView = {
  id: string;
  chatId: string;
  messageId: string | null;
  fileName: string;
  mime: string;
  bytes: number;
  createdAt: string;
};

// Sağlayıcıya iletilecek görsel: base64 gövde (data: öneki olmadan).
export type ChatImage = {
  mime: string;
  base64: string;
  fileName: string;
};

type AttachmentRow = {
  id: string;
  chat_id: string;
  message_id: string | null;
  file_name: string;
  mime: string;
  bytes: number;
  created_at: string;
};

const ATTACHMENT_COLUMNS = "id, chat_id, message_id, file_name, mime, bytes, created_at";

function toView(row: AttachmentRow): AttachmentView {
  return {
    id: row.id,
    chatId: row.chat_id,
    messageId: row.message_id,
    fileName: row.file_name,
    mime: row.mime,
    bytes: Number(row.bytes),
    createdAt: row.created_at,
  };
}

export function sniffImageMime(buffer: Buffer): ImageMime | null {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer.toString("ascii", 1, 4) === "PNG") {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (buffer.length >= 6 && buffer.toString("ascii", 0, 4) === "GIF8") {
    return "image/gif";
  }
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return null;
}

export function decodeImagePayload(dataBase64: string): Buffer {
  const trimmed = dataBase64.trim();
  const body = trimmed.startsWith("data:") && trimmed.includes(",") ? trimmed.slice(trimmed.indexOf(",") + 1) : trimmed;
  // Base64, ikili verinin ~4/3 katıdır; büyük metni çözmeden önce reddet.
  if (body.length > Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 8) {
    throw new HttpError(413, "Görsel en fazla 8 MB olabilir.");
  }
  if (!body || body.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
    throw new HttpError(400, "Görsel verisi geçersiz (base64 bekleniyor).");
  }
  const buffer = Buffer.from(body, "base64");
  if (buffer.length === 0) {
    throw new HttpError(400, "Görsel boş.");
  }
  if (buffer.length > MAX_ATTACHMENT_BYTES) {
    throw new HttpError(413, "Görsel en fazla 8 MB olabilir.");
  }
  return buffer;
}

function sanitizeFileName(raw: string): string {
  const base = raw.replace(/[\\/]+/g, "_").replace(/[\u0000-\u001f]/g, "").trim();
  return base.slice(0, 120) || "gorsel";
}

function assertChatExists(db: AppDatabase, chatId: string): void {
  if (!db.prepare("SELECT 1 FROM chats WHERE id = ?").get(chatId)) {
    throw new HttpError(404, "Sohbet bulunamadı.");
  }
}

export function saveImageAttachment(
  db: AppDatabase,
  input: { chatId: string; fileName: string; dataBase64: string },
): AttachmentView {
  assertChatExists(db, input.chatId);
  const buffer = decodeImagePayload(input.dataBase64);
  const mime = sniffImageMime(buffer);
  if (!mime) {
    throw new HttpError(400, "Yalnızca PNG, JPEG, WEBP veya GIF görselleri eklenebilir.");
  }
  const id = randomUUID();
  const fileName = sanitizeFileName(input.fileName);
  db.prepare(
    `INSERT INTO message_attachments (id, chat_id, message_id, file_name, mime, bytes, data)
     VALUES (?, ?, NULL, ?, ?, ?, ?)`,
  ).run(id, input.chatId, fileName, mime, buffer.length, buffer);
  return toView(
    db.prepare(`SELECT ${ATTACHMENT_COLUMNS} FROM message_attachments WHERE id = ?`).get(id) as AttachmentRow,
  );
}

/**
 * Gönderilecek görsel kimliklerini doğrular: aynı sohbete ait, henüz bir mesaja bağlanmamış
 * ve sayı sınırı içinde olmalıdır. Mesaj kaydedilmeden önce çağrılır.
 */
export function assertLinkableAttachments(db: AppDatabase, chatId: string, ids: string[]): string[] {
  const unique = Array.from(new Set(ids));
  if (unique.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new HttpError(400, `Bir mesaja en fazla ${MAX_ATTACHMENTS_PER_MESSAGE} görsel eklenebilir.`);
  }
  for (const id of unique) {
    const row = db
      .prepare("SELECT chat_id, message_id FROM message_attachments WHERE id = ?")
      .get(id) as { chat_id: string; message_id: string | null } | undefined;
    if (!row || row.chat_id !== chatId) {
      throw new HttpError(400, "Eklenen görsel bu sohbette bulunamadı.");
    }
    if (row.message_id) {
      throw new HttpError(400, "Eklenen görsel zaten bir mesaja bağlı.");
    }
  }
  return unique;
}

export function linkAttachmentsToMessage(db: AppDatabase, messageId: string, ids: string[]): void {
  const update = db.prepare("UPDATE message_attachments SET message_id = ? WHERE id = ? AND message_id IS NULL");
  for (const id of ids) {
    update.run(messageId, id);
  }
}

export function listMessageAttachments(db: AppDatabase, messageId: string): AttachmentView[] {
  const rows = db
    .prepare(
      `SELECT ${ATTACHMENT_COLUMNS} FROM message_attachments WHERE message_id = ? ORDER BY created_at, rowid`,
    )
    .all(messageId) as AttachmentRow[];
  return rows.map(toView);
}

export function loadAttachmentData(db: AppDatabase, id: string): { mime: string; fileName: string; data: Buffer } | null {
  const row = db
    .prepare("SELECT mime, file_name, data FROM message_attachments WHERE id = ?")
    .get(id) as { mime: string; file_name: string; data: Uint8Array } | undefined;
  if (!row) return null;
  return { mime: row.mime, fileName: row.file_name, data: Buffer.from(row.data) };
}

export function loadChatImages(db: AppDatabase, ids: string[]): ChatImage[] {
  const images: ChatImage[] = [];
  for (const id of ids) {
    const found = loadAttachmentData(db, id);
    if (found) {
      images.push({ mime: found.mime, base64: found.data.toString("base64"), fileName: found.fileName });
    }
  }
  return images;
}
