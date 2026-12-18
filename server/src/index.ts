import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import type { Context } from "hono";
import { listTables, openDatabase, resolveDatabasePath } from "./db.ts";
import {
  appendMessage,
  chatExists,
  createChat,
  listChats,
  listMessages,
  streamCompletion,
  touchChat,
  type ChatTurn,
} from "./chat.ts";
import {
  DEFAULT_BASE_URLS,
  HttpError,
  PROVIDER_KINDS,
  checkOllama,
  createProvider,
  deleteProvider,
  getProviderRecord,
  listModels,
  listProviders,
} from "./providers.ts";
import {
  AVAILABLE_TOOLS,
  createAgent,
  deleteAgent,
  listAgents,
  updateAgent,
} from "./agents.ts";

const host = process.env.MAR_HOST ?? "127.0.0.1";
const port = Number(process.env.MAR_PORT ?? "47821");
const dbPath = resolveDatabasePath();
const db = openDatabase(dbPath);

const app = new Hono();

app.use(
  "*",
  cors({
    origin: [
      "http://localhost:1420",
      "http://127.0.0.1:1420",
      "https://tauri.localhost",
      "http://tauri.localhost",
    ],
  }),
);

app.onError((error, c) => {
  if (error instanceof HttpError) {
    return c.json({ error: error.message }, error.status as 400 | 404 | 502);
  }
  console.error(error);
  return c.json({ error: "Beklenmeyen bir sunucu hatası oluştu." }, 500);
});

function notFound(c: Context, message: string) {
  return c.json({ error: message }, 404);
}

app.get("/health", (c) => {
  return c.json({
    status: "hazir",
    service: "multi-agent-rag",
    database: true,
    dbPath,
    tables: listTables(db),
  });
});

// ---- Sağlayıcılar ----

app.get("/providers", (c) => {
  return c.json({ providers: listProviders(db), kinds: PROVIDER_KINDS, defaults: DEFAULT_BASE_URLS });
});

app.post("/providers", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçersiz istek gövdesi.");
  }
  const provider = createProvider(db, {
    name: String(body.name ?? ""),
    kind: body.kind,
    baseUrl: body.baseUrl,
    apiKey: body.apiKey,
  });
  return c.json({ provider }, 201);
});

app.delete("/providers/:id", (c) => {
  const removed = deleteProvider(db, c.req.param("id"));
  return removed ? c.json({ ok: true }) : notFound(c, "Sağlayıcı bulunamadı.");
});

app.get("/providers/:id/models", async (c) => {
  const record = getProviderRecord(db, c.req.param("id"));
  if (!record) {
    return notFound(c, "Sağlayıcı bulunamadı.");
  }
  const models = await listModels(record);
  return c.json({ models });
});

app.get("/ollama/status", async (c) => {
  const baseUrl = c.req.query("baseUrl") || DEFAULT_BASE_URLS.ollama;
  return c.json(await checkOllama(baseUrl));
});

// ---- Ajanlar ----

app.get("/agents", (c) => {
  return c.json({ agents: listAgents(db), availableTools: AVAILABLE_TOOLS });
});

app.post("/agents", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçersiz istek gövdesi.");
  }
  const agent = createAgent(db, body);
  return c.json({ agent }, 201);
});

app.put("/agents/:id", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçersiz istek gövdesi.");
  }
  const agent = updateAgent(db, c.req.param("id"), body);
  return agent ? c.json({ agent }) : notFound(c, "Ajan bulunamadı.");
});

app.delete("/agents/:id", (c) => {
  const removed = deleteAgent(db, c.req.param("id"));
  return removed ? c.json({ ok: true }) : notFound(c, "Ajan bulunamadı.");
});

// ---- Sohbetler ----

app.get("/chats", (c) => {
  return c.json({ chats: listChats(db) });
});

app.post("/chats", async (c) => {
  const body = await c.req.json<{ title?: string }>().catch(() => ({} as { title?: string }));
  return c.json({ chat: createChat(db, body.title) }, 201);
});

app.get("/chats/:id/messages", (c) => {
  const chatId = c.req.param("id");
  if (!chatExists(db, chatId)) {
    return notFound(c, "Sohbet bulunamadı.");
  }
  return c.json({ messages: listMessages(db, chatId) });
});

type SendBody = { content?: unknown; providerId?: unknown; model?: unknown };

app.post("/chats/:id/messages", async (c) => {
  const chatId = c.req.param("id");
  if (!chatExists(db, chatId)) {
    return notFound(c, "Sohbet bulunamadı.");
  }

  const body = (await c.req.json<SendBody>().catch(() => null)) as SendBody | null;
  const content = typeof body?.content === "string" ? body.content.trim() : "";
  const providerId = typeof body?.providerId === "string" ? body.providerId : "";
  const model = typeof body?.model === "string" ? body.model.trim() : "";

  if (!content) {
    throw new HttpError(400, "Mesaj boş olamaz.");
  }
  if (!providerId || !model) {
    throw new HttpError(400, "Sağlayıcı ve model seçilmelidir.");
  }

  const provider = getProviderRecord(db, providerId);
  if (!provider) {
    throw new HttpError(400, "Seçilen sağlayıcı bulunamadı.");
  }

  appendMessage(db, chatId, "user", content, null);
  touchChat(db, chatId, providerId, model, content);

  const history: ChatTurn[] = listMessages(db, chatId).map((message) => ({
    role: message.role,
    content: message.content,
  }));

  return streamSSE(c, async (stream) => {
    const send = (payload: Record<string, unknown>) =>
      stream.writeSSE({ data: JSON.stringify(payload) });

    let answer = "";
    try {
      const generator = streamCompletion(provider, model, history, c.req.raw.signal);
      for await (const text of generator) {
        answer += text;
        await send({ type: "delta", text });
      }

      const saved = appendMessage(db, chatId, "assistant", answer, model);
      touchChat(db, chatId, providerId, model);
      await send({ type: "done", message: saved });
    } catch (error) {
      if (c.req.raw.signal.aborted) {
        return;
      }
      const message = error instanceof Error ? error.message : "Bilinmeyen hata.";
      await send({ type: "error", message });
    }
  });
});

const server = serve(
  {
    fetch: app.fetch,
    hostname: host,
    port,
  },
  (info) => {
    console.log(`Arka uç hazır: http://${info.address}:${info.port}`);
  },
);

function shutdown() {
  server.close();
  db.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
