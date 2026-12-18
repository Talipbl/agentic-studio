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
  agentId: string | null;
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

export type ToolName = "read_file" | "write_file" | "search_dir" | "run_terminal";

export type ToolInfo = {
  name: ToolName;
  label: string;
  description: string;
  requiresApproval: boolean;
};

export type Agent = {
  id: string;
  name: string;
  role: string;
  systemPrompt: string;
  providerId: string | null;
  model: string | null;
  tools: ToolName[];
  createdAt: string;
};

export type AgentsResponse = {
  agents: Agent[];
  availableTools: ToolInfo[];
};

export type CliToolStatusState = "missing" | "auth_required" | "ready";

export type CliToolStatus = {
  id: string;
  name: string;
  description: string;
  binary: string;
  optional: boolean;
  state: CliToolStatusState;
  installed: boolean;
  authenticated: boolean;
  detail: string;
  loginHint: string;
  binaryPath: string | null;
};

export type ApprovalRequest = {
  approvalId: string;
  toolName: ToolName;
  args: Record<string, unknown>;
  summary: string;
};

export type StreamEvent =
  | { type: "delta"; text: string }
  | { type: "tool_call"; id: string; name: ToolName; args: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: ToolName; ok: boolean; output: string }
  | ({ type: "approval_required" } & ApprovalRequest)
  | { type: "done"; message: Message }
  | { type: "error"; message: string };

export type CompareEvent =
  | { type: "tool_delta"; toolId: string; text: string }
  | { type: "tool_done"; toolId: string; exitCode: number; output: string; durationMs: number }
  | { type: "tool_error"; toolId: string; message: string; durationMs: number }
  | { type: "compare_done" };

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

export function fetchAgents(): Promise<AgentsResponse> {
  return request("/agents");
}

export function createAgent(input: {
  name: string;
  role: string;
  systemPrompt: string;
  providerId?: string | null;
  model?: string | null;
  tools: ToolName[];
}): Promise<{ agent: Agent }> {
  return request("/agents", { method: "POST", body: JSON.stringify(input) });
}

export function updateAgent(
  id: string,
  input: {
    name: string;
    role: string;
    systemPrompt: string;
    providerId?: string | null;
    model?: string | null;
    tools: ToolName[];
  },
): Promise<{ agent: Agent }> {
  return request(`/agents/${id}`, { method: "PUT", body: JSON.stringify(input) });
}

export function deleteAgent(id: string): Promise<{ ok: boolean }> {
  return request(`/agents/${id}`, { method: "DELETE" });
}

export function respondToApproval(approvalId: string, approved: boolean): Promise<{ ok: boolean }> {
  return request(`/approvals/${approvalId}`, {
    method: "POST",
    body: JSON.stringify({ approved }),
  });
}

export function fetchTools(): Promise<{ tools: ToolInfo[]; defaultWorkspaceDir: string }> {
  return request("/tools");
}

export function fetchCliTools(): Promise<{ tools: CliToolStatus[] }> {
  return request("/cli-tools");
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
  payload: {
    content: string;
    providerId?: string;
    model?: string;
    agentId?: string | null;
    cliToolId?: string | null;
    workspaceDir?: string;
  },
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

export async function runCliCompare(
  payload: { prompt: string; toolIds: [string, string]; workspaceDir?: string },
  onEvent: (event: CompareEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`${BACKEND_URL}/cli-tools/compare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok || !response.body) {
    const data = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? `Karşılaştırma başlatılamadı (${response.status}).`);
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
          onEvent(JSON.parse(line.slice(5).trim()) as CompareEvent);
        }
      }
      boundary = buffer.indexOf("\n\n");
    }
  }
}
