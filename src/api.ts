export const BACKEND_URL = "http://127.0.0.1:47821";

export type HealthResponse = {
  status: string;
  service: string;
  database: boolean;
  dbPath: string;
  tables: string[];
};

export type ProviderKind = "ollama" | "openai-compatible";

export type Provider = {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  hasKey: boolean;
  enabled: boolean;
};

export type ProvidersResponse = {
  providers: Provider[];
  kinds: ProviderKind[];
  defaults: Record<ProviderKind, string>;
};

export type ChatSummary = {
  id: string;
  title: string;
  providerId: string | null;
  model: string | null;
  updatedAt: string;
};

export type Message = {
  id: string;
  chatId: string;
  role: "user" | "assistant";
  content: string;
  model: string | null;
  createdAt: string;
};

export type OllamaStatus = {
  reachable: boolean;
  baseUrl: string;
  modelCount: number;
};

export type ModelChoice = { providerId: string; model: string };

export type StreamEvent =
  | { type: "delta"; text: string }
  | { type: "done"; message: Message }
  | { type: "error"; message: string };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BACKEND_URL}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const data = (await response.json().catch(() => null)) as
    | (T & { error?: string })
    | null;
  if (!response.ok) {
    throw new Error(data?.error ?? `İstek başarısız oldu (${response.status}).`);
  }
  return data as T;
}

export async function fetchHealth(): Promise<HealthResponse> {
  return request<HealthResponse>("/health");
}

export function fetchProviders(): Promise<ProvidersResponse> {
  return request<ProvidersResponse>("/providers");
}

export function createProvider(input: {
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  apiKey?: string;
}): Promise<{ provider: Provider }> {
  return request("/providers", { method: "POST", body: JSON.stringify(input) });
}

export function deleteProvider(id: string): Promise<{ ok: boolean }> {
  return request(`/providers/${id}`, { method: "DELETE" });
}

export function fetchModels(providerId: string): Promise<{ models: string[] }> {
  return request(`/providers/${providerId}/models`);
}

export function fetchOllamaStatus(): Promise<OllamaStatus> {
  return request("/ollama/status");
}

export function fetchChats(): Promise<{ chats: ChatSummary[] }> {
  return request("/chats");
}

export function createChat(): Promise<{ chat: ChatSummary }> {
  return request("/chats", { method: "POST", body: JSON.stringify({}) });
}

export function fetchMessages(chatId: string): Promise<{ messages: Message[] }> {
  return request(`/chats/${chatId}/messages`);
}

// Mesajı gönderir ve SSE akışını olay olay işler.
export async function sendMessage(
  chatId: string,
  payload: { content: string; providerId: string; model: string },
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`${BACKEND_URL}/chats/${chatId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok || !response.body) {
    const data = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? `Mesaj gönderilemedi (${response.status}).`);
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

    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      for (const line of block.split("\n")) {
        if (line.startsWith("data:")) {
          onEvent(JSON.parse(line.slice(5).trim()) as StreamEvent);
        }
      }
      boundary = buffer.indexOf("\n\n");
    }
  }
}
