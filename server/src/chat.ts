import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { HttpError, fetchWithTimeout, type ProviderRecord } from "./providers.ts";

export type ChatSummary = {
  id: string;
  title: string;
  providerId: string | null;
  model: string | null;
  updatedAt: string;
};

export type MessageView = {
  id: string;
  chatId: string;
  role: "user" | "assistant";
  content: string;
  model: string | null;
  createdAt: string;
};

type ChatRow = {
  id: string;
  title: string;
  provider_id: string | null;
  model: string | null;
  updated_at: string;
};

type MessageRow = {
  id: string;
  chat_id: string;
  role: "user" | "assistant";
  content: string;
  model: string | null;
  created_at: string;
};

const DEFAULT_TITLE = "Yeni sohbet";

function toChat(row: ChatRow): ChatSummary {
  return {
    id: row.id,
    title: row.title,
    providerId: row.provider_id,
    model: row.model,
    updatedAt: row.updated_at,
  };
}

function toMessage(row: MessageRow): MessageView {
  return {
    id: row.id,
    chatId: row.chat_id,
    role: row.role,
    content: row.content,
    model: row.model,
    createdAt: row.created_at,
  };
}

export function listChats(db: AppDatabase): ChatSummary[] {
  const rows = db
    .prepare("SELECT id, title, provider_id, model, updated_at FROM chats ORDER BY updated_at DESC")
    .all() as ChatRow[];
  return rows.map(toChat);
}

export function createChat(db: AppDatabase, title?: string): ChatSummary {
  const id = randomUUID();
  const cleanTitle = title?.trim() || DEFAULT_TITLE;
  db.prepare("INSERT INTO chats (id, title) VALUES (?, ?)").run(id, cleanTitle);
  return toChat(
    db.prepare("SELECT id, title, provider_id, model, updated_at FROM chats WHERE id = ?").get(id) as ChatRow,
  );
}

export function chatExists(db: AppDatabase, chatId: string): boolean {
  return db.prepare("SELECT 1 FROM chats WHERE id = ?").get(chatId) !== undefined;
}

export function listMessages(db: AppDatabase, chatId: string): MessageView[] {
  const rows = db
    .prepare(
      `SELECT id, chat_id, role, content, model, created_at
       FROM messages WHERE chat_id = ? ORDER BY created_at, rowid`,
    )
    .all(chatId) as MessageRow[];
  return rows.map(toMessage);
}

export function appendMessage(
  db: AppDatabase,
  chatId: string,
  role: "user" | "assistant",
  content: string,
  model: string | null,
): MessageView {
  const id = randomUUID();
  db.prepare("INSERT INTO messages (id, chat_id, role, content, model) VALUES (?, ?, ?, ?, ?)").run(
    id,
    chatId,
    role,
    content,
    model,
  );
  return toMessage(
    db.prepare("SELECT id, chat_id, role, content, model, created_at FROM messages WHERE id = ?").get(id) as MessageRow,
  );
}

export function touchChat(
  db: AppDatabase,
  chatId: string,
  providerId: string,
  model: string,
  firstUserMessage?: string,
): void {
  db.prepare(
    `UPDATE chats SET provider_id = ?, model = ?, updated_at = datetime('now') WHERE id = ?`,
  ).run(providerId, model, chatId);

  if (firstUserMessage) {
    const current = db.prepare("SELECT title FROM chats WHERE id = ?").get(chatId) as { title: string };
    if (current.title === DEFAULT_TITLE) {
      const title = firstUserMessage.replace(/\s+/g, " ").trim().slice(0, 48) || DEFAULT_TITLE;
      db.prepare("UPDATE chats SET title = ? WHERE id = ?").run(title, chatId);
    }
  }
}

export type ChatTurn = { role: "user" | "assistant"; content: string };

// Sağlayıcıya giden akışı ortak bir dizi olarak üretir: yalnızca metin parçaları.
export async function* streamCompletion(
  provider: ProviderRecord,
  model: string,
  messages: ChatTurn[],
  signal: AbortSignal,
): AsyncGenerator<string> {
  if (provider.kind === "ollama") {
    const response = await fetchWithTimeout(
      `${provider.baseUrl}/api/chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, messages, stream: true }),
        signal,
      },
      120_000,
    );
    for await (const line of readLines(response)) {
      const chunk = JSON.parse(line) as { message?: { content?: string }; done?: boolean; error?: string };
      if (chunk.error) {
        throw new HttpError(502, chunk.error);
      }
      if (chunk.message?.content) {
        yield chunk.message.content;
      }
      if (chunk.done) {
        return;
      }
    }
    return;
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (provider.apiKey) {
    headers.Authorization = `Bearer ${provider.apiKey}`;
  }
  const response = await fetchWithTimeout(
    `${provider.baseUrl}/chat/completions`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ model, messages, stream: true }),
      signal,
    },
    120_000,
  );
  for await (const line of readLines(response)) {
    if (!line.startsWith("data:")) {
      continue;
    }
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      return;
    }
    const chunk = JSON.parse(data) as {
      choices?: Array<{ delta?: { content?: string } }>;
      error?: { message?: string };
    };
    if (chunk.error) {
      throw new HttpError(502, chunk.error.message ?? "Sağlayıcı hatası");
    }
    const text = chunk.choices?.[0]?.delta?.content;
    if (text) {
      yield text;
    }
  }
}

async function* readLines(response: Response): AsyncGenerator<string> {
  if (!response.body) {
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) {
        yield line;
      }
      newline = buffer.indexOf("\n");
    }
  }

  const rest = (buffer + decoder.decode()).trim();
  if (rest) {
    yield rest;
  }
}
