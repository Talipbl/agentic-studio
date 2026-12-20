import { randomUUID } from "node:crypto";
import type { AppDatabase } from "./db.ts";
import { HttpError, fetchWithTimeout, type ProviderRecord } from "./providers.ts";
import type { ToolDefinition } from "./tools.ts";

export type ChatSummary = {
  id: string;
  title: string;
  agentId: string | null;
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
  agent_id: string | null;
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
    agentId: row.agent_id,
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
    .prepare("SELECT id, title, agent_id, provider_id, model, updated_at FROM chats ORDER BY updated_at DESC")
    .all() as ChatRow[];
  return rows.map(toChat);
}

export function createChat(db: AppDatabase, title?: string): ChatSummary {
  const id = randomUUID();
  const cleanTitle = title?.trim() || DEFAULT_TITLE;
  db.prepare("INSERT INTO chats (id, title) VALUES (?, ?)").run(id, cleanTitle);
  return toChat(
    db
      .prepare("SELECT id, title, agent_id, provider_id, model, updated_at FROM chats WHERE id = ?")
      .get(id) as ChatRow,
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
  providerId: string | null,
  model: string,
  firstUserMessage?: string,
  agentId: string | null = null,
): void {
  db.prepare(
    `UPDATE chats SET agent_id = ?, provider_id = ?, model = ?, updated_at = datetime('now') WHERE id = ?`,
  ).run(agentId, providerId, model, chatId);

  if (firstUserMessage) {
    const current = db.prepare("SELECT title FROM chats WHERE id = ?").get(chatId) as { title: string };
    if (current.title === DEFAULT_TITLE) {
      const title = firstUserMessage.replace(/\s+/g, " ").trim().slice(0, 48) || DEFAULT_TITLE;
      db.prepare("UPDATE chats SET title = ? WHERE id = ?").run(title, chatId);
    }
  }
}

export type ToolCallRequest = {
  id: string;
  name: string;
  args: Record<string, unknown>;
};

export type ChatTurn =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string;
      tool_calls?: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }>;
    }
  | { role: "tool"; content: string; tool_call_id?: string; name?: string };

export type StreamChunk =
  | { type: "delta"; text: string }
  | { type: "tool_call"; call: ToolCallRequest };

function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

// Sağlayıcıya giden akışı ortak bir dizi olarak üretir: metin parçaları ve araç çağrıları.
export async function* streamCompletion(
  provider: ProviderRecord,
  model: string,
  messages: ChatTurn[],
  signal: AbortSignal,
  tools?: ToolDefinition[],
): AsyncGenerator<StreamChunk> {
  const hasTools = Boolean(tools && tools.length > 0);

  if (provider.kind === "ollama") {
    const ollamaMessages = messages.map((turn) => {
      if (turn.role === "assistant" && turn.tool_calls?.length) {
        return {
          role: "assistant",
          content: turn.content,
          tool_calls: turn.tool_calls.map((tc) => ({
            function: {
              name: tc.function.name,
              arguments: parseToolArgs(tc.function.arguments),
            },
          })),
        };
      }
      if (turn.role === "tool") {
        return { role: "tool", content: turn.content };
      }
      return { role: turn.role, content: turn.content };
    });

    const payload: Record<string, unknown> = {
      model,
      messages: ollamaMessages,
      stream: true,
    };
    if (hasTools) {
      payload.tools = tools;
    }

    const response = await fetchWithTimeout(
      `${provider.baseUrl}/api/chat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      },
      120_000,
    );
    for await (const line of readLines(response)) {
      const chunk = JSON.parse(line) as {
        message?: {
          content?: string;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: unknown } }>;
        };
        done?: boolean;
        error?: string;
      };
      if (chunk.error) {
        throw new HttpError(502, chunk.error);
      }
      if (chunk.message?.content) {
        yield { type: "delta", text: chunk.message.content };
      }
      if (chunk.message?.tool_calls?.length) {
        for (const tc of chunk.message.tool_calls) {
          const name = tc.function?.name;
          if (name) {
            yield {
              type: "tool_call",
              call: {
                id: tc.id ?? `call_${randomUUID().slice(0, 8)}`,
                name,
                args: parseToolArgs(tc.function?.arguments),
              },
            };
          }
        }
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
  const payload: Record<string, unknown> = { model, messages, stream: true };
  if (hasTools) {
    payload.tools = tools;
  }

  const response = await fetchWithTimeout(
    `${provider.baseUrl}/chat/completions`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal,
    },
    120_000,
  );

  const pendingCalls = new Map<number, { id: string; name: string; argsText: string }>();

  for await (const line of readLines(response)) {
    if (!line.startsWith("data:")) {
      continue;
    }
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      break;
    }
    const chunk = JSON.parse(data) as {
      choices?: Array<{
        delta?: {
          content?: string;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
      error?: { message?: string };
    };
    if (chunk.error) {
      throw new HttpError(502, chunk.error.message ?? "Sağlayıcı hatası");
    }
    const delta = chunk.choices?.[0]?.delta;
    if (delta?.content) {
      yield { type: "delta", text: delta.content };
    }
    if (delta?.tool_calls) {
      for (const tc of delta.tool_calls) {
        const index = tc.index ?? 0;
        const current = pendingCalls.get(index) ?? {
          id: tc.id ?? `call_${randomUUID().slice(0, 8)}`,
          name: "",
          argsText: "",
        };
        if (tc.id) {
          current.id = tc.id;
        }
        if (tc.function?.name) {
          current.name += tc.function.name;
        }
        if (tc.function?.arguments) {
          current.argsText += tc.function.arguments;
        }
        pendingCalls.set(index, current);
      }
    }
  }

  for (const [, pending] of Array.from(pendingCalls.entries()).sort((a, b) => a[0] - b[0])) {
    if (pending.name) {
      yield {
        type: "tool_call",
        call: {
          id: pending.id,
          name: pending.name,
          args: parseToolArgs(pending.argsText),
        },
      };
    }
  }
}

export async function completeText(
  provider: ProviderRecord,
  model: string,
  messages: ChatTurn[],
  signal: AbortSignal,
): Promise<string> {
  let text = "";
  for await (const chunk of streamCompletion(provider, model, messages, signal)) {
    if (chunk.type === "delta") {
      text += chunk.text;
    }
  }
  return text;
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
