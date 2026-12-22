import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  assertLinkableAttachments,
  linkAttachmentsToMessage,
  listMessageAttachments,
  loadChatImages,
  MAX_ATTACHMENT_BYTES,
  saveImageAttachment,
  sniffImageMime,
} from "./attachments.ts";
import { appendMessage, createChat, listMessages, streamCompletion, toOpenAiMessages, type ChatTurn } from "./chat.ts";
import { openDatabase, type AppDatabase } from "./db.ts";
import type { ProviderRecord } from "./providers.ts";
import { executeTool } from "./tools.ts";

// 1x1 PNG
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const TEXT_BASE64 = Buffer.from("bu bir metin dosyasi").toString("base64");

type CapturedRequest = { url: string; body: Record<string, unknown> };

function startMockProvider(): Promise<{ server: Server; baseUrl: string; captured: CapturedRequest[] }> {
  const captured: CapturedRequest[] = [];
  return new Promise((resolve) => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        captured.push({ url: req.url ?? "", body });
        if (req.url === "/api/chat") {
          res.writeHead(200, { "Content-Type": "application/x-ndjson" });
          res.end(`${JSON.stringify({ message: { content: "tamam" }, done: true })}\n`);
          return;
        }
        if (req.url === "/chat/completions") {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "tamam" } }] })}\n\n`);
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        res.writeHead(404).end();
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("mock bind failed");
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, captured });
    });
  });
}

async function collectText(gen: AsyncGenerator<{ type: string; text?: string }>): Promise<string> {
  let text = "";
  for await (const chunk of gen) {
    if (chunk.type === "delta" && chunk.text) text += chunk.text;
  }
  return text;
}

describe("Dilim 3 — Vision AI (görsel ekleri, sağlayıcı uyarlaması, read_image)", () => {
  let tmpDir: string;
  let db: AppDatabase;
  let mock: { server: Server; baseUrl: string; captured: CapturedRequest[] };

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "mar-vision-test-"));
    db = openDatabase(join(tmpDir, "test.db"));
    mock = await startMockProvider();
  });

  after(async () => {
    mock.server.closeAllConnections();
    await new Promise<void>((resolve) => mock.server.close(() => resolve()));
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("detects image types from file signatures and rejects non-images", () => {
    assert.equal(sniffImageMime(Buffer.from(PNG_BASE64, "base64")), "image/png");
    assert.equal(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])), "image/jpeg");
    assert.equal(sniffImageMime(Buffer.from("GIF89a....", "ascii")), "image/gif");
    assert.equal(sniffImageMime(Buffer.from("RIFF0000WEBPVP8 ", "ascii")), "image/webp");
    assert.equal(sniffImageMime(Buffer.from("bu bir metin")), null);
  });

  it("stores a validated image attachment and rejects text disguised as image", () => {
    const chat = createChat(db, "Görsel testi");
    const saved = saveImageAttachment(db, { chatId: chat.id, fileName: "../ekran.png", dataBase64: PNG_BASE64 });
    assert.equal(saved.mime, "image/png");
    assert.equal(saved.fileName, ".._ekran.png", "path separators must be sanitized");
    assert.equal(saved.messageId, null);

    assert.throws(
      () => saveImageAttachment(db, { chatId: chat.id, fileName: "sahte.png", dataBase64: TEXT_BASE64 }),
      /PNG, JPEG, WEBP veya GIF/,
    );
    assert.throws(
      () => saveImageAttachment(db, { chatId: "olmayan-sohbet", fileName: "a.png", dataBase64: PNG_BASE64 }),
      /Sohbet bulunamadı/,
    );
  });

  it("rejects images larger than the 8 MB limit", () => {
    const chat = createChat(db, "Büyük görsel");
    const oversized = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1);
    oversized.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    assert.throws(
      () =>
        saveImageAttachment(db, {
          chatId: chat.id,
          fileName: "buyuk.png",
          dataBase64: oversized.toString("base64"),
        }),
      /en fazla 8 MB/,
    );
  });

  it("links attachments to a message only once and only within the same chat", () => {
    const chat = createChat(db, "Bağlama testi");
    const other = createChat(db, "Diğer sohbet");
    const att = saveImageAttachment(db, { chatId: chat.id, fileName: "a.png", dataBase64: PNG_BASE64 });

    assert.throws(() => assertLinkableAttachments(db, other.id, [att.id]), /bu sohbette bulunamadı/);

    const ids = assertLinkableAttachments(db, chat.id, [att.id, att.id]);
    assert.deepEqual(ids, [att.id], "duplicate ids are collapsed");

    const message = appendMessage(db, chat.id, "user", "Bu görselde ne var?", null);
    linkAttachmentsToMessage(db, message.id, ids);

    assert.throws(() => assertLinkableAttachments(db, chat.id, [att.id]), /zaten bir mesaja bağlı/);

    const listed = listMessages(db, chat.id);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].attachments.length, 1);
    assert.equal(listed[0].attachments[0].id, att.id);
    assert.equal(listMessageAttachments(db, message.id).length, 1);

    const images = loadChatImages(db, [att.id]);
    assert.equal(images.length, 1);
    assert.equal(images[0].mime, "image/png");
    assert.equal(images[0].base64, PNG_BASE64);
  });

  it("maps user images to Ollama 'images' and to OpenAI image_url content parts", async () => {
    const turns: ChatTurn[] = [
      { role: "system", content: "Sen bir asistansın." },
      { role: "user", content: "Bu ne?", images: [{ mime: "image/png", base64: PNG_BASE64, fileName: "a.png" }] },
    ];

    const openAi = toOpenAiMessages(turns) as Array<{ role: string; content: unknown }>;
    assert.equal(openAi[0].content, "Sen bir asistansın.");
    const parts = openAi[1].content as Array<Record<string, unknown>>;
    assert.deepEqual(parts[0], { type: "text", text: "Bu ne?" });
    assert.deepEqual(parts[1], {
      type: "image_url",
      image_url: { url: `data:image/png;base64,${PNG_BASE64}` },
    });

    const ollamaProvider = {
      id: "p-ollama",
      name: "Ollama",
      kind: "ollama",
      baseUrl: mock.baseUrl,
      apiKey: null,
      enabled: true,
    } as unknown as ProviderRecord;
    const openAiProvider = {
      id: "p-openai",
      name: "OpenAI uyumlu",
      kind: "openai-compatible",
      baseUrl: mock.baseUrl,
      apiKey: "test-key",
      enabled: true,
    } as unknown as ProviderRecord;

    const startIndex = mock.captured.length;
    const signal = new AbortController().signal;
    assert.equal(await collectText(streamCompletion(ollamaProvider, "qwen3-vl", turns, signal)), "tamam");
    assert.equal(await collectText(streamCompletion(openAiProvider, "gpt-4o", turns, signal)), "tamam");

    const [ollamaReq, openAiReq] = mock.captured.slice(startIndex);
    assert.equal(ollamaReq.url, "/api/chat");
    const ollamaMessages = ollamaReq.body.messages as Array<Record<string, unknown>>;
    assert.deepEqual(ollamaMessages[1], { role: "user", content: "Bu ne?", images: [PNG_BASE64] });

    assert.equal(openAiReq.url, "/chat/completions");
    const openAiMessages = openAiReq.body.messages as Array<Record<string, unknown>>;
    const openAiUser = openAiMessages[1].content as Array<Record<string, unknown>>;
    assert.equal(openAiUser[1].type, "image_url");
    assert.ok(
      JSON.stringify(openAiReq.body).includes(`data:image/png;base64,${PNG_BASE64}`),
      "OpenAI payload must carry the data URL",
    );
    assert.equal("images" in openAiMessages[1], false, "internal images field must not leak to OpenAI");
  });

  it("read_image returns a validated image for the model and rejects unsafe or non-image files", async () => {
    const workspace = join(tmpDir, "ws");
    rmSync(workspace, { recursive: true, force: true });
    mkdirSync(join(workspace, "docs"), { recursive: true });
    writeFileSync(join(workspace, "docs", "diagram.png"), Buffer.from(PNG_BASE64, "base64"));
    writeFileSync(join(workspace, "notlar.png"), "bu gerçek bir png değil");

    const ok = await executeTool("read_image", { path: "docs/diagram.png" }, workspace, db);
    assert.equal(ok.ok, true);
    assert.equal(ok.images?.length, 1);
    assert.equal(ok.images?.[0].mime, "image/png");
    assert.equal(ok.images?.[0].base64, PNG_BASE64);
    assert.equal(ok.images?.[0].fileName, "diagram.png");

    const fake = await executeTool("read_image", { path: "notlar.png" }, workspace, db);
    assert.equal(fake.ok, false);
    assert.equal(fake.images, undefined);

    const escape = await executeTool("read_image", { path: "../../etc/passwd" }, workspace, db);
    assert.equal(escape.ok, false);
    assert.match(escape.output, /çalışma klasörü dışına/);
  });
});
