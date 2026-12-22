export const BACKEND_URL =
  (import.meta.env.VITE_BACKEND_URL as string | undefined)?.replace(/\/+$/, "") ||
  "http://127.0.0.1:47821";

export type HealthResponse = {
  status: string;
  service: string;
  database: boolean;
  dbPath: string;
  tables: string[];
  rag?: {
    sidecar: boolean;
    engine: string;
    embedding: string;
  };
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

export type AttachmentView = {
  id: string;
  chatId: string;
  messageId: string | null;
  fileName: string;
  mime: string;
  bytes: number;
  createdAt: string;
};

export type Message = {
  id: string;
  chatId: string;
  role: "user" | "assistant";
  content: string;
  model: string | null;
  createdAt: string;
  attachments?: AttachmentView[];
};

export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const ATTACHMENT_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";

export function attachmentUrl(id: string): string {
  return `${BACKEND_URL}/attachments/${encodeURIComponent(id)}`;
}

// Dosyayı base64 olarak okur (data: öneki olmadan) ve sunucuya yükler.
export async function uploadAttachment(chatId: string, file: File): Promise<AttachmentView> {
  const dataBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Görsel okunamadı."));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
  const data = await request<{ attachment: AttachmentView }>("/attachments", {
    method: "POST",
    body: JSON.stringify({ chatId, fileName: file.name, dataBase64 }),
  });
  return data.attachment;
}

export type OllamaStatus = {
  reachable: boolean;
  baseUrl: string;
  modelCount: number;
};

export type ModelChoice = { providerId: string; model: string };

export type ToolName =
  | "read_file"
  | "write_file"
  | "search_dir"
  | "run_terminal"
  | "save_note"
  | "search_notes"
  | "add_todo"
  | "list_todos"
  | "complete_todo"
  | "manage_recurring"
  | "read_calendar"
  | "recall_memory"
  | "open_new_chat"
  | "update_agent_instructions"
  | "read_image"
  | "ask_user";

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

export type CliToolModelRecord = {
  model: string;
  enabled: boolean;
  syncedAt: string;
};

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
  models?: string[];
  allModels?: CliToolModelRecord[];
};

export type Project = {
  id: string;
  name: string;
  color: string;
  icon?: string;
  workspaceDir: string | null;
  description: string;
  decisionCount: number;
  createdAt: string;
  updatedAt: string;
};

export type ProjectDecision = {
  id: string;
  projectId: string;
  sessionId: string | null;
  title: string;
  summary: string;
  createdAt: string;
};

export type SingleNodeRunEvent =
  | { type: "start"; resolvedModel: string }
  | { type: "session"; sessionId: string }
  | { type: "delta"; text: string }
  | { type: "done"; output: string; latencyMs: number; resolvedModel: string }
  | { type: "error"; message: string; latencyMs: number };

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
  | ({ type: "question_required" } & PendingQuestion)
  | { type: "done"; message: Message }
  | { type: "error"; message: string };

export type CompareEvent =
  | { type: "tool_delta"; toolId: string; text: string }
  | { type: "tool_done"; toolId: string; exitCode: number; output: string; durationMs: number }
  | { type: "tool_error"; toolId: string; message: string; durationMs: number }
  | { type: "compare_done" };

export type WorkflowMode = "sequential" | "team";
export type StepTargetType = "agent" | "model" | "cli";

export type StepCondition = "always" | "on_success" | "on_failure";
export type StepMapOver = "none" | "files" | "lines";

export type WorkflowStep = {
  id: string;
  name: string;
  instruction: string;
  targetType: StepTargetType;
  agentId: string | null;
  providerId: string | null;
  model: string | null;
  cliToolId: string | null;
  systemPrompt: string;
  condition?: StepCondition;
  maxLoops?: number;
  mapOver?: StepMapOver;
};

export type Workflow = {
  id: string;
  name: string;
  description: string;
  mode: WorkflowMode;
  steps: WorkflowStep[];
  createdAt: string;
  updatedAt: string;
};

export type WorkflowRunStatus = "running" | "completed" | "failed" | "cancelled";
export type WorkflowStepRunStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export type WorkflowRunSummary = {
  id: string;
  workflowId: string | null;
  workflowName: string;
  mode: WorkflowMode;
  input: string;
  workspaceDir: string;
  status: WorkflowRunStatus;
  finalOutput: string;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
};

export type WorkflowRunStepView = {
  id: string;
  runId: string;
  stepIndex: number;
  stepName: string;
  targetType: string;
  targetLabel: string;
  prompt: string;
  output: string;
  status: WorkflowStepRunStatus;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};

export type WorkflowRunDetail = {
  run: WorkflowRunSummary;
  steps: WorkflowRunStepView[];
};

export type WorkflowRunEvent =
  | {
      type: "run_start";
      runId: string;
      workflowId: string;
      workflowName: string;
      mode: WorkflowMode;
      steps: Array<{
        stepIndex: number;
        stepName: string;
        targetType: string;
        targetLabel: string;
      }>;
    }
  | { type: "step_start"; runId: string; stepIndex: number; stepName: string; targetLabel: string }
  | { type: "step_delta"; runId: string; stepIndex: number; text: string }
  | { type: "step_done"; runId: string; stepIndex: number; output: string }
  | { type: "step_error"; runId: string; stepIndex: number; message: string }
  | {
      type: "run_done";
      runId: string;
      status: WorkflowRunStatus;
      finalOutput: string;
      error?: string;
    };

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

export type QuestionOption = { id: string; label: string; description?: string };

export type PendingQuestion = {
  questionId: string;
  agentName: string;
  question: string;
  options: QuestionOption[];
  allowFreeText: boolean;
  expiresAt: string;
};

export function fetchPendingQuestions(chatId?: string): Promise<{ questions: PendingQuestionRecord[] }> {
  const query = chatId ? `?chatId=${encodeURIComponent(chatId)}` : "";
  return request(`/questions/pending${query}`);
}

export type PendingQuestionRecord = {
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

export function answerQuestion(
  questionId: string,
  input: { optionId?: string; text?: string },
): Promise<{ ok: boolean }> {
  return request(`/questions/${questionId}/answer`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function cancelQuestion(questionId: string): Promise<{ ok: boolean }> {
  return request(`/questions/${questionId}/cancel`, { method: "POST" });
}

export function fetchTools(): Promise<{ tools: ToolInfo[]; defaultWorkspaceDir: string }> {
  return request("/tools");
}

export function pickWorkspaceFolder(current?: string): Promise<{ path: string | null }> {
  return request("/workspace/pick", {
    method: "POST",
    body: JSON.stringify({ current: current?.trim() || undefined }),
  });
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
    cliModel?: string | null;
    workspaceDir?: string;
    attachmentIds?: string[];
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

export function fetchWorkflows(): Promise<{ workflows: Workflow[] }> {
  return request("/workflows");
}

export function createWorkflow(input: {
  name: string;
  description: string;
  mode: WorkflowMode;
  steps: WorkflowStep[];
}): Promise<{ workflow: Workflow }> {
  return request("/workflows", { method: "POST", body: JSON.stringify(input) });
}

export function updateWorkflow(
  id: string,
  input: {
    name: string;
    description: string;
    mode: WorkflowMode;
    steps: WorkflowStep[];
  },
): Promise<{ workflow: Workflow }> {
  return request(`/workflows/${id}`, { method: "PUT", body: JSON.stringify(input) });
}

export function deleteWorkflow(id: string): Promise<{ ok: boolean }> {
  return request(`/workflows/${id}`, { method: "DELETE" });
}

export function fetchWorkflowRuns(): Promise<{ runs: WorkflowRunSummary[] }> {
  return request("/workflow-runs");
}

export function fetchWorkflowRun(runId: string): Promise<WorkflowRunDetail> {
  return request(`/workflow-runs/${runId}`);
}

export function cancelWorkflowRun(runId: string): Promise<{ ok: boolean }> {
  return request(`/workflow-runs/${runId}/cancel`, { method: "POST" });
}

export async function runWorkflow(
  workflowId: string,
  payload: {
    input: string;
    workspaceDir?: string;
    fallbackProviderId?: string | null;
    fallbackModel?: string | null;
  },
  onEvent: (event: WorkflowRunEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`${BACKEND_URL}/workflows/${workflowId}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok || !response.body) {
    const data = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? `İş akışı başlatılamadı (${response.status}).`);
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
          onEvent(JSON.parse(line.slice(5).trim()) as WorkflowRunEvent);
        }
      }
      boundary = buffer.indexOf("\n\n");
    }
  }
}

export type TaskDomain =
  | "coding"
  | "debugging"
  | "architecture"
  | "research"
  | "writing"
  | "general";

export type CapabilityProfile = {
  id: string;
  targetType: StepTargetType;
  targetId: string;
  model: string;
  label: string;
  domain: TaskDomain;
  score: number;
  successCount: number;
  failureCount: number;
  avgLatencyMs: number;
  userThumbsUp: number;
  userThumbsDown: number;
  overrideCount: number;
  managerNotes: string;
  updatedAt: string;
};

export type TaskEvaluation = {
  id: string;
  sessionId: string | null;
  domain: TaskDomain;
  taskSummary: string;
  targetType: StepTargetType;
  targetId: string;
  model: string;
  targetLabel: string;
  success: boolean;
  latencyMs: number;
  userRating: number | null;
  wasOverridden: boolean;
  managerNote: string;
  createdAt: string;
};

export type OrchestratorPreset = {
  id: string;
  name: string;
  description: string;
  preferredChannel: "auto" | StepTargetType;
  preferredCliToolId: string | null;
  preferredAgentId: string | null;
  preferredProviderId: string | null;
  preferredModel: string | null;
  allowedChannels: StepTargetType[];
  createdAt: string;
};

export type ExistingGridAgent = {
  id: string;
  name: string;
  role: string;
  targetType?: StepTargetType | null;
  targetId?: string | null;
  providerId?: string | null;
  model?: string | null;
  targetLabel?: string | null;
  status: string;
  externalSessionId?: string | null;
  lastOutput?: string;
  conversationHistory?: Array<{ role: "user" | "assistant"; content: string }>;
};

export type PlannedStep = {
  id: string;
  name: string;
  instruction: string;
  targetType: StepTargetType;
  targetId: string;
  providerId: string | null;
  model: string | null;
  cliMode?: "agent" | "plan" | "ask";
  targetLabel: string;
  reason: string;
  score: number;
  recommendedKey: string;
  parentStepId?: string | null;
  dependsOn?: string[];
  isSubAgent?: boolean;
  depth?: number;
  checkAfterSec?: number;
  action?: "spawn" | "continue";
  existingNodeId?: string | null;
  externalSessionId?: string | null;
  connectFromNodeIds?: string[];
};

export type OrchestratorPlan = {
  planId: string;
  task: string;
  domain: TaskDomain;
  domainLabel: string;
  decidedBy: "manager_auto" | "manager_model" | "preset" | "user_override";
  presetName: string | null;
  reasoning: string;
  preserveGrid?: boolean;
  directReply?: string | null;
  steps: PlannedStep[];
  relevantProfiles: CapabilityProfile[];
  managerMode?: "auto" | "explicit";
  managerProviderId?: string | null;
  managerModel?: string | null;
  managerLabel?: string | null;
};

export type OrchestratorSettings = {
  providerId: string | null;
  model: string | null;
};

export type ManagerRequest = {
  managerMode?: "auto" | "explicit";
  managerProviderId?: string | null;
  managerModel?: string | null;
};

export type PriorStepContext = {
  name: string;
  status: "done" | "stopped" | "error";
  output: string;
};

export type ManagerAction =
  | {
      id: string;
      type: "open_new_chat";
      title: string;
      initialMessage?: string;
      autoStart?: boolean;
      contextSummary?: string;
      reason: string;
    }
  | {
      id: string;
      type: "update_agent_instructions";
      agentId: string;
      agentName: string;
      currentSystemPrompt: string;
      newSystemPrompt: string;
      reason: string;
    };

export type OrchestrationEvent =
  | { type: "run_started"; runId: string }
  | { type: "manager_planning"; phase: "planning" | "intervening"; message: string }
  | { type: "manager_intervention"; note: string; plan: OrchestratorPlan }
  | { type: "plan_ready"; plan: OrchestratorPlan }
  | {
      type: "manager_action_approval";
      approvalId: string;
      action: ManagerAction;
      summary: string;
    }
  | {
      type: "manager_action_result";
      approvalId: string;
      action: ManagerAction;
      approved: boolean;
      ok: boolean;
      output: string;
      createdChatId?: string;
    }
  | { type: "subagent_spawned"; parentStepIndex: number; stepIndex: number; step: PlannedStep }
  | {
      type: "subagent_continued";
      parentStepIndex: number;
      stepIndex: number;
      instruction: string;
      turn: number;
    }
  | { type: "step_waiting"; stepIndex: number; waitingFor: number[]; reason: string }
  | { type: "step_start"; stepIndex: number; step: PlannedStep }
  | {
      type: "step_session";
      stepIndex: number;
      externalSessionId: string;
      existingNodeId?: string | null;
    }
  | { type: "step_delta"; stepIndex: number; text: string }
  | { type: "step_activity"; stepIndex: number; text: string }
  | {
      type: "step_question_required";
      stepIndex: number;
      questionId: string;
      agentName: string;
      question: string;
      options: QuestionOption[];
      allowFreeText: boolean;
      expiresAt: string;
    }
  | { type: "step_cli_chunk"; stepIndex: number; stream: "stdout" | "stderr"; text: string }
  | { type: "step_done"; stepIndex: number; output: string; latencyMs: number }
  | { type: "step_stopped"; stepIndex: number; partialOutput: string; reason: string; latencyMs: number }
  | { type: "step_error"; stepIndex: number; message: string; latencyMs: number }
  | {
      type: "manager_supervision";
      stepIndex: number;
      supervisorName?: string;
      parentStepIndex?: number | null;
      action: "wait" | "revise_and_restart" | "cancel_and_reassign" | "abort_step";
      reason: string;
      elapsedMs: number;
      silentMs: number;
      nextCheckSec?: number;
      newTargetLabel?: string;
    }
  | {
      type: "step_reassigned";
      stepIndex: number;
      step: PlannedStep;
      reason: string;
      attempt: number;
    }
  | {
      type: "step_appended";
      stepIndex: number;
      step: PlannedStep;
      dependsOnIndices: number[];
      reason: string;
    }
  | {
      type: "manager_live_reply";
      message: string;
      action: string;
    }
  | {
      type: "open_new_session_requested";
      title: string;
      initialTask: string;
      autoStart: boolean;
      contextSummary?: string;
    }
  | {
      type: "evaluation_recorded";
      stepIndex: number;
      evaluation: TaskEvaluation;
      profile: CapabilityProfile;
    }
  | {
      type: "rag_context";
      sources: RagSource[];
      indexLabel: string | null;
    }
  | {
      type: "orchestration_done";
      status: "completed" | "failed" | "stopped";
      finalOutput: string;
      finalStepName?: string;
    };

export function fetchCapabilities(): Promise<{
  profiles: CapabilityProfile[];
  domains: TaskDomain[];
  domainLabels: Record<TaskDomain, string>;
}> {
  return request("/capabilities");
}

export function updateCapability(input: {
  targetType: StepTargetType;
  targetId: string;
  model?: string;
  label: string;
  domain: TaskDomain;
  score?: number;
  managerNotes?: string;
}): Promise<{ profile: CapabilityProfile }> {
  return request("/capabilities", { method: "PUT", body: JSON.stringify(input) });
}

export function fetchEvaluations(): Promise<{ evaluations: TaskEvaluation[] }> {
  return request("/evaluations");
}

export function rateEvaluation(
  id: string,
  rating: 1 | -1,
): Promise<{ evaluation: TaskEvaluation; profile: CapabilityProfile | null }> {
  return request(`/evaluations/${id}/rate`, {
    method: "POST",
    body: JSON.stringify({ rating }),
  });
}

export function fetchPresets(): Promise<{ presets: OrchestratorPreset[] }> {
  return request("/presets");
}

export function fetchOrchestratorSettings(): Promise<OrchestratorSettings> {
  return request("/settings/orchestrator");
}

export function updateOrchestratorSettings(input: OrchestratorSettings): Promise<OrchestratorSettings> {
  return request("/settings/orchestrator", { method: "PUT", body: JSON.stringify(input) });
}

export function planTask(input: {
  task: string;
  workspaceDir?: string;
  presetId?: string | null;
  projectId?: string | null;
} & ManagerRequest &
  RagRequest): Promise<{ plan: OrchestratorPlan }> {
  return request("/orchestrator/plan", { method: "POST", body: JSON.stringify(input) });
}

export type SequencedOrchestrationEvent = OrchestrationEvent & { _seq?: number };

export type ActiveStudioRunSummary = {
  runId: string;
  studioSessionId: string | null;
  task: string;
  status: "running" | "completed" | "failed" | "stopped";
  startedAt: number;
  finishedAt: number | null;
  lastSeq: number;
  steps: Array<{
    stepIndex: number;
    stepId: string;
    name: string;
    targetLabel: string;
    status: string;
    bytesStreamed: number;
  }>;
};

async function consumeOrchestrationSse(
  response: Response,
  onEvent: (event: SequencedOrchestrationEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!response.body) {
    throw new Error("Akış gövdesi alınamadı.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let receivedTerminal = false;

  const processBlock = (block: string) => {
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) {
        const raw = line.slice(5).trim();
        if (!raw) continue;
        const parsed = JSON.parse(raw) as SequencedOrchestrationEvent;
        if (parsed.type === "orchestration_done") {
          receivedTerminal = true;
        }
        onEvent(parsed);
      }
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        processBlock(buffer);
      }
      break;
    }
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      processBlock(block);
      boundary = buffer.indexOf("\n\n");
    }
  }

  if (!receivedTerminal && !signal?.aborted) {
    throw new Error("Akış bağlantısı görev tamamlanmadan kesildi.");
  }
}

async function streamOrchestrationEndpoint(
  path: string,
  payload: Record<string, unknown>,
  onEvent: (event: SequencedOrchestrationEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`${BACKEND_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok || !response.body) {
    const data = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? `Yönetici görevi başlatılamadı (${response.status}).`);
  }

  await consumeOrchestrationSse(response, onEvent, signal);
}

export function fetchStudioSessionActiveRun(
  sessionId: string,
): Promise<{ run: ActiveStudioRunSummary | null }> {
  return request(`/studio/sessions/${encodeURIComponent(sessionId)}/active-run`);
}

export async function attachStudioSessionStream(
  sessionId: string,
  options: { afterSeq?: number; runId?: string | null },
  onEvent: (event: SequencedOrchestrationEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const params = new URLSearchParams();
  if (options.afterSeq && options.afterSeq > 0) {
    params.set("afterSeq", String(options.afterSeq));
  }
  if (options.runId) {
    params.set("runId", options.runId);
  }
  const qs = params.toString();
  const response = await fetch(
    `${BACKEND_URL}/studio/sessions/${encodeURIComponent(sessionId)}/stream${qs ? `?${qs}` : ""}`,
    { method: "GET", signal },
  );
  if (!response.ok || !response.body) {
    const data = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? `Oturum akışına bağlanılamadı (${response.status}).`);
  }
  await consumeOrchestrationSse(response, onEvent, signal);
}

export function executePlan(
  payload: {
    studioSessionId?: string | null;
    task?: string;
    workspaceDir?: string;
    presetId?: string | null;
    projectId?: string | null;
    existingAgents?: ExistingGridAgent[];
    plan?: OrchestratorPlan;
  } & ManagerRequest &
    RagRequest,
  onEvent: (event: SequencedOrchestrationEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return streamOrchestrationEndpoint(
    "/orchestrator/execute",
    payload as Record<string, unknown>,
    onEvent,
    signal,
  );
}

export function interveneOrchestration(
  payload: {
    studioSessionId?: string | null;
    originalTask: string;
    intervention: string;
    priorSteps: PriorStepContext[];
    existingAgents?: ExistingGridAgent[];
    workspaceDir?: string;
    presetId?: string | null;
    projectId?: string | null;
  } & ManagerRequest &
    RagRequest,
  onEvent: (event: SequencedOrchestrationEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return streamOrchestrationEndpoint(
    "/orchestrator/intervene",
    payload as Record<string, unknown>,
    onEvent,
    signal,
  );
}

export async function runSingleNode(
  payload: {
    nodeId?: string | null;
    nodeName: string;
    role: string;
    systemPrompt: string;
    agentId?: string | null;
    providerId?: string | null;
    model?: string | null;
    externalSessionId?: string | null;
    conversationHistory?: Array<{ role: "user" | "assistant"; content: string }>;
    prompt: string;
    upstreamOutputs?: Array<{ name: string; role?: string; output: string }>;
    workspaceDir?: string;
    projectId?: string | null;
  } & RagRequest,
  onEvent: (event: SingleNodeRunEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(`${BACKEND_URL}/orchestrator/run-node`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok || !response.body) {
    const data = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? `Tekil ajan çalıştırılamadı (${response.status}).`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let receivedTerminal = false;

  const processBlock = (block: string) => {
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) {
        const raw = line.slice(5).trim();
        if (!raw) continue;
        const parsed = JSON.parse(raw) as SingleNodeRunEvent;
        if (parsed.type === "done" || parsed.type === "error") {
          receivedTerminal = true;
        }
        onEvent(parsed);
      }
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        processBlock(buffer);
      }
      break;
    }
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      processBlock(block);
      boundary = buffer.indexOf("\n\n");
    }
  }

  if (!receivedTerminal && !signal?.aborted) {
    throw new Error("Ajan akış bağlantısı yanıt tamamlanmadan kesildi.");
  }
}

export function cancelOrchestrationRun(runId: string): Promise<{ ok: boolean }> {
  return request(`/orchestrator/runs/${runId}/cancel`, { method: "POST" });
}

export function fetchStudioSessions<T = Record<string, unknown>>(): Promise<{ sessions: T[] }> {
  return request("/studio/sessions");
}

export function saveStudioSession(id: string, snapshot: Record<string, unknown>): Promise<{ ok: boolean }> {
  return request(`/studio/sessions/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(snapshot),
  });
}

export function deleteStudioSessionApi(id: string): Promise<{ ok: boolean }> {
  return request(`/studio/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function cancelOrchestrationStep(runId: string, stepIndex: number): Promise<{ ok: boolean }> {
  return request(`/orchestrator/runs/${runId}/steps/${stepIndex}/cancel`, { method: "POST" });
}

export function sendActiveRunMessage(
  runId: string,
  message: string,
): Promise<{ ok: boolean; action: string; reply: string }> {
  return request(`/orchestrator/runs/${encodeURIComponent(runId)}/message`, {
    method: "POST",
    body: JSON.stringify({ message }),
  });
}

export function syncCliToolModels(
  toolId: string,
): Promise<{ allModels: CliToolModelRecord[]; tools: CliToolStatus[] }> {
  return request(`/cli-tools/${toolId}/sync-models`, { method: "POST" });
}

export function setCliToolModelEnabled(
  toolId: string,
  model: string,
  enabled: boolean,
): Promise<{ allModels: CliToolModelRecord[]; tools: CliToolStatus[] }> {
  return request(`/cli-tools/${toolId}/models/${encodeURIComponent(model)}`, {
    method: "PUT",
    body: JSON.stringify({ enabled }),
  });
}

export function setAllCliToolModelsEnabled(
  toolId: string,
  enabled: boolean,
): Promise<{ allModels: CliToolModelRecord[]; tools: CliToolStatus[] }> {
  return request(`/cli-tools/${toolId}/models`, {
    method: "PUT",
    body: JSON.stringify({ enabled }),
  });
}

export function fetchProjects(): Promise<{ projects: Project[] }> {
  return request("/projects");
}

export function createProject(input: {
  name: string;
  color?: string;
  icon?: string;
  workspaceDir?: string | null;
  description?: string;
}): Promise<{ project: Project }> {
  return request("/projects", { method: "POST", body: JSON.stringify(input) });
}

export function ensureProjectForWorkspace(
  workspaceDir: string,
): Promise<{ project: Project; created: boolean }> {
  return request("/projects/ensure-workspace", {
    method: "POST",
    body: JSON.stringify({ workspaceDir }),
  });
}

export function updateProject(
  id: string,
  input: {
    name?: string;
    color?: string;
    icon?: string;
    workspaceDir?: string | null;
    description?: string;
  },
): Promise<{ project: Project }> {
  return request(`/projects/${id}`, { method: "PUT", body: JSON.stringify(input) });
}

export function deleteProject(id: string): Promise<{ ok: boolean }> {
  return request(`/projects/${id}`, { method: "DELETE" });
}

export function fetchProjectDecisions(
  projectId: string,
): Promise<{ project: Project; decisions: ProjectDecision[] }> {
  return request(`/projects/${projectId}/decisions`);
}

export function createProjectDecision(
  projectId: string,
  input: { title: string; summary: string; sessionId?: string | null },
): Promise<{ decision: ProjectDecision }> {
  return request(`/projects/${projectId}/decisions`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function deleteProjectDecision(
  projectId: string,
  decisionId: string,
): Promise<{ ok: boolean }> {
  return request(`/projects/${projectId}/decisions/${decisionId}`, { method: "DELETE" });
}

export type RagIndexStatus = "idle" | "indexing" | "ready" | "error";

export type RagIndex = {
  id: string;
  rootPath: string;
  label: string;
  status: RagIndexStatus;
  fileCount: number;
  chunkCount: number;
  embeddingMode: "local" | "provider" | "python";
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export type RagSource = {
  kind: "file" | "memory";
  path: string;
  startLine?: number;
  endLine?: number;
  snippet: string;
  score: number;
};

export type RagRequest = {
  ragEnabled?: boolean;
  ragIndexId?: string | null;
};

export function fetchRagIndexes(): Promise<{ indexes: RagIndex[] }> {
  return request("/rag/indexes");
}

export function fetchRagIndexByRoot(path: string): Promise<{ index: RagIndex | null }> {
  return request(`/rag/indexes/by-root?path=${encodeURIComponent(path)}`);
}

export function createRagIndex(input: { rootPath: string; label?: string }): Promise<{ index: RagIndex }> {
  return request("/rag/indexes", { method: "POST", body: JSON.stringify(input) });
}

export function reindexRagIndex(id: string): Promise<{ index: RagIndex }> {
  return request(`/rag/indexes/${id}/reindex`, { method: "POST" });
}

export function deleteRagIndex(id: string): Promise<{ ok: boolean }> {
  return request(`/rag/indexes/${id}`, { method: "DELETE" });
}

export function searchRag(input: {
  query: string;
  indexId?: string | null;
  rootPath?: string | null;
  limit?: number;
}): Promise<{ index: RagIndex | null; hits: RagSource[] }> {
  return request("/rag/search", { method: "POST", body: JSON.stringify(input) });
}

export function fetchMemory(query?: string, projectId?: string | null): Promise<{ items: RagSource[] }> {
  const params = new URLSearchParams();
  if (query?.trim()) params.set("q", query.trim());
  if (projectId) params.set("projectId", projectId);
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return request(`/memory${suffix}`);
}

// ---- Stage 6: Personal Assistant & Notifications ----

export type AssistantNote = {
  id: string;
  title: string;
  content: string;
  tags: string[];
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
};

export type TodoStatus = "open" | "done";
export type TodoPriority = "low" | "normal" | "high";

export type AssistantTodo = {
  id: string;
  title: string;
  notes: string;
  status: TodoStatus;
  priority: TodoPriority;
  dueAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type RecurringSchedule = "daily" | "weekdays" | "weekly" | "monthly";

export type AssistantRecurringTask = {
  id: string;
  title: string;
  description: string;
  schedule: RecurringSchedule;
  timeOfDay: string;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CalendarSourceKind = "ics_url" | "ics_file" | "manual";

export type CalendarSource = {
  id: string;
  name: string;
  kind: CalendarSourceKind;
  sourceUri: string;
  enabled: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
};

export type CalendarEvent = {
  id: string;
  sourceId: string;
  sourceName: string;
  externalUid: string | null;
  title: string;
  description: string;
  location: string;
  startAt: string;
  endAt: string | null;
  allDay: boolean;
};

export type NotificationKind =
  | "task_done"
  | "approval_required"
  | "recurring_due"
  | "info"
  | "error";

export type AppNotification = {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  sourceType: string | null;
  sourceId: string | null;
  read: boolean;
  createdAt: string;
};

export type PendingApproval = {
  id: string;
  chatId: string;
  toolName: ToolName;
  args: Record<string, unknown>;
  summary: string;
  createdAt: string;
};

export function fetchAssistantNotes(query?: string): Promise<{ notes: AssistantNote[] }> {
  const q = query?.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
  return request(`/assistant/notes${q}`);
}

export function createAssistantNote(input: {
  title?: string;
  content: string;
  tags?: string[] | string;
  pinned?: boolean;
}): Promise<{ note: AssistantNote }> {
  return request("/assistant/notes", { method: "POST", body: JSON.stringify(input) });
}

export function updateAssistantNote(
  id: string,
  input: { title?: string; content?: string; tags?: string[] | string; pinned?: boolean },
): Promise<{ note: AssistantNote }> {
  return request(`/assistant/notes/${id}`, { method: "PUT", body: JSON.stringify(input) });
}

export function deleteAssistantNote(id: string): Promise<{ ok: boolean }> {
  return request(`/assistant/notes/${id}`, { method: "DELETE" });
}

export function fetchAssistantTodos(status: "all" | "open" | "done" = "all"): Promise<{ todos: AssistantTodo[] }> {
  return request(`/assistant/todos?status=${status}`);
}

export function createAssistantTodo(input: {
  title: string;
  notes?: string;
  priority?: TodoPriority;
  dueAt?: string | null;
}): Promise<{ todo: AssistantTodo }> {
  return request("/assistant/todos", { method: "POST", body: JSON.stringify(input) });
}

export function toggleAssistantTodo(id: string): Promise<{ todo: AssistantTodo }> {
  return request(`/assistant/todos/${id}/toggle`, { method: "POST" });
}

export function deleteAssistantTodo(id: string): Promise<{ ok: boolean }> {
  return request(`/assistant/todos/${id}`, { method: "DELETE" });
}

export function fetchRecurringTasks(): Promise<{ tasks: AssistantRecurringTask[] }> {
  return request("/assistant/recurring");
}

export function createRecurringTask(input: {
  title: string;
  description?: string;
  schedule?: RecurringSchedule;
  timeOfDay?: string;
}): Promise<{ task: AssistantRecurringTask }> {
  return request("/assistant/recurring", { method: "POST", body: JSON.stringify(input) });
}

export function updateRecurringTask(
  id: string,
  input: {
    title?: string;
    description?: string;
    schedule?: RecurringSchedule;
    timeOfDay?: string;
    enabled?: boolean;
  },
): Promise<{ task: AssistantRecurringTask }> {
  return request(`/assistant/recurring/${id}`, { method: "PUT", body: JSON.stringify(input) });
}

export function runRecurringTaskNow(id: string): Promise<{ task: AssistantRecurringTask; todo: AssistantTodo }> {
  return request(`/assistant/recurring/${id}/run`, { method: "POST" });
}

export function deleteRecurringTask(id: string): Promise<{ ok: boolean }> {
  return request(`/assistant/recurring/${id}`, { method: "DELETE" });
}

export function fetchCalendarSources(): Promise<{ sources: CalendarSource[] }> {
  return request("/assistant/calendar/sources");
}

export function createCalendarSource(input: {
  name: string;
  kind: CalendarSourceKind;
  sourceUri?: string;
}): Promise<{ source: CalendarSource; imported: number }> {
  return request("/assistant/calendar/sources", { method: "POST", body: JSON.stringify(input) });
}

export function syncCalendarSource(id: string): Promise<{ source: CalendarSource; imported: number }> {
  return request(`/assistant/calendar/sources/${id}/sync`, { method: "POST" });
}

export function deleteCalendarSource(id: string): Promise<{ ok: boolean }> {
  return request(`/assistant/calendar/sources/${id}`, { method: "DELETE" });
}

export function fetchCalendarEvents(days = 14): Promise<{
  connected: boolean;
  sourceCount: number;
  events: CalendarEvent[];
}> {
  return request(`/assistant/calendar/events?days=${days}`);
}

export function createCalendarEvent(input: {
  title: string;
  startAt: string;
  endAt?: string;
  location?: string;
  description?: string;
  allDay?: boolean;
}): Promise<{ event: CalendarEvent }> {
  return request("/assistant/calendar/events", { method: "POST", body: JSON.stringify(input) });
}

export function deleteCalendarEvent(id: string): Promise<{ ok: boolean }> {
  return request(`/assistant/calendar/events/${id}`, { method: "DELETE" });
}

export function fetchNotifications(): Promise<{
  notifications: AppNotification[];
  pendingApprovals: PendingApproval[];
}> {
  return request("/notifications");
}

export function markNotificationRead(id: string): Promise<{ ok: boolean }> {
  return request(`/notifications/${id}/read`, { method: "POST" });
}

export function markAllNotificationsRead(): Promise<{ ok: boolean; updated: number }> {
  return request("/notifications/read-all", { method: "POST" });
}

export function clearNotifications(): Promise<{ ok: boolean; deleted: number }> {
  return request("/notifications", { method: "DELETE" });
}

export function subscribeNotificationsStream(
  onNotification: (notification: AppNotification) => void,
): () => void {
  let closed = false;
  let controller: AbortController | null = null;
  let retryTimer: number | null = null;

  const connect = async () => {
    if (closed) return;
    controller = new AbortController();
    try {
      const response = await fetch(`${BACKEND_URL}/notifications/stream`, {
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status}`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf("\n");
        while (idx !== -1) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (line.startsWith("data:")) {
            try {
              const payload = JSON.parse(line.slice(5).trim()) as {
                type?: string;
                notification?: AppNotification;
              };
              if (payload.type === "notification" && payload.notification) {
                onNotification(payload.notification);
              }
            } catch {
              // ignore parse error
            }
          }
          idx = buffer.indexOf("\n");
        }
      }
    } catch {
      // reconnect below
    }

    if (!closed) {
      retryTimer = window.setTimeout(() => {
        void connect();
      }, 3000);
    }
  };

  void connect();

  return () => {
    closed = true;
    controller?.abort();
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
    }
  };
}

// ---- Stage 7: Security, Export & App Info ----

export type SandboxMode = "workspace" | "strict" | "off";

export type CommandAuditLog = {
  id: string;
  toolName: string;
  command: string;
  workspaceDir: string;
  sandboxMode: SandboxMode;
  status: "ok" | "error" | "blocked" | "denied";
  approved: boolean;
  durationMs: number;
  outputPreview: string;
  createdAt: string;
};

export type SecurityPolicyResponse = {
  sandboxMode: SandboxMode;
  tools: ToolInfo[];
  agents: Array<{ id: string; name: string; role: string; tools: ToolName[] }>;
};

export type ExportMarkdownResponse = {
  path: string;
  filename: string;
  bytes: number;
  markdown: string;
};

export type AppVersionResponse = {
  version: string;
  nodeVersion: string;
  platform: string;
  updateChannel: string;
  pythonRagAvailable: boolean;
};

export function fetchSecurityPolicy(): Promise<SecurityPolicyResponse> {
  return request("/security/policy");
}

export function updateSandboxMode(sandboxMode: SandboxMode): Promise<{ sandboxMode: SandboxMode }> {
  return request("/security/policy", { method: "PUT", body: JSON.stringify({ sandboxMode }) });
}

export function fetchCommandLogs(limit = 80): Promise<{ logs: CommandAuditLog[] }> {
  return request(`/security/logs?limit=${limit}`);
}

export function clearCommandLogs(): Promise<{ ok: boolean; deleted: number }> {
  return request("/security/logs", { method: "DELETE" });
}

export function exportChatMarkdown(
  chatId: string,
  workspaceDir?: string,
): Promise<ExportMarkdownResponse> {
  return request(`/export/chat/${chatId}`, {
    method: "POST",
    body: JSON.stringify({ workspaceDir }),
  });
}

export function exportWorkflowMarkdown(
  workflowId: string,
  workspaceDir?: string,
): Promise<ExportMarkdownResponse> {
  return request(`/export/workflow/${workflowId}`, {
    method: "POST",
    body: JSON.stringify({ workspaceDir }),
  });
}

export function exportWorkflowRunMarkdown(
  runId: string,
  workspaceDir?: string,
): Promise<ExportMarkdownResponse> {
  return request(`/export/workflow-run/${runId}`, {
    method: "POST",
    body: JSON.stringify({ workspaceDir }),
  });
}

export function exportStudioTaskMarkdown(input: {
  title: string;
  workspaceDir?: string;
  targetPath?: string;
  skipWrite?: boolean;
  messages: Array<{ sender: string; time?: string; text: string }>;
  nodes?: Array<{ name: string; role?: string; status?: string; output?: string }>;
}): Promise<ExportMarkdownResponse> {
  return request("/export/studio-task", { method: "POST", body: JSON.stringify(input) });
}

export function fetchAppVersion(): Promise<AppVersionResponse> {
  return request("/app/version");
}

// ---- Hooks Management ----

export type HookEventName =
  | "beforeSubmitPrompt"
  | "preToolUse"
  | "postToolUse"
  | "postToolUseFailure"
  | "beforeShellExecution"
  | "afterShellExecution"
  | "beforeReadFile"
  | "afterFileEdit"
  | "beforeCliRun"
  | "afterCliRun"
  | "subagentStart"
  | "subagentStop"
  | "stop";

export type HookScope = "user" | "project";

export type HookDefinition = {
  command: string;
  type?: "command";
  timeout?: number;
  matcher?: string;
  failClosed?: boolean;
};

export type HooksOverviewResponse = {
  workspaceDir: string;
  projectPath: string;
  userPath: string;
  projectExists: boolean;
  userExists: boolean;
  projectHooks: Partial<Record<HookEventName, HookDefinition[]>>;
  userHooks: Partial<Record<HookEventName, HookDefinition[]>>;
  errors: string[];
  availableEvents: HookEventName[];
};

export type HookTestResult = {
  ok: boolean;
  permission: "allow" | "deny" | "ask";
  userMessage?: string;
  agentMessage?: string;
  updatedInput?: Record<string, unknown>;
  updatedPrompt?: string;
  additionalContext?: string;
  error?: string;
};

export function fetchHooks(workspaceDir?: string): Promise<HooksOverviewResponse> {
  const qs = workspaceDir ? `?workspaceDir=${encodeURIComponent(workspaceDir)}` : "";
  return request(`/hooks${qs}`);
}

export function saveHooks(input: {
  scope: HookScope;
  workspaceDir?: string;
  hooks: Partial<Record<HookEventName, HookDefinition[]>>;
}): Promise<HooksOverviewResponse> {
  return request("/hooks", { method: "PUT", body: JSON.stringify(input) });
}

export function testHook(input: {
  scope: HookScope;
  workspaceDir?: string;
  event: HookEventName;
  hook: HookDefinition;
  payload?: Record<string, unknown>;
}): Promise<{ result: HookTestResult }> {
  return request("/hooks/test", { method: "POST", body: JSON.stringify(input) });
}

// ---- Operasyon ve Gözlemlenebilirlik (Dilim 1) ----

export type RunSpanRecord = {
  id: string;
  runId: string;
  parentSpanId: string | null;
  kind: "plan" | "step" | "llm" | "tool" | "cli";
  name: string;
  status: "ok" | "error" | "stopped" | "running";
  provider: string | null;
  model: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  latencyMs: number;
  error: string | null;
  createdAt: string;
};

export type OrchestrationRunHistoryItem = {
  runId: string;
  sessionId: string | null;
  task: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  errorSummary: string | null;
};

export type OpsSummaryResponse = {
  activeRuns: number;
  queueDepth: number;
  interruptedCount: number;
  otel?: {
    enabled: boolean;
    endpoint: string;
    serviceName: string;
    exportedSpans: number;
    receiverMode?: "embedded" | "external" | "disabled";
  };
  sidecar: {
    reachable: boolean;
    engine: string;
    embedding: string;
  };
  last24h: {
    totalRuns: number;
    failedRuns: number;
    errorRate: number;
    p50StepLatencyMs: number;
    p95StepLatencyMs: number;
    totalSpans: number;
  };
  recentRuns: OrchestrationRunHistoryItem[];
  recentErrors: RunSpanRecord[];
};

export type InterruptedRunView = {
  runId: string;
  studioSessionId: string | null;
  task: string;
  status: string;
  pendingApproval: {
    approvalId: string;
    summary: string;
  } | null;
  updatedAt: string;
};

export function fetchOpsSummary(): Promise<OpsSummaryResponse> {
  return request("/ops/summary");
}

export function fetchRunSpans(runId: string): Promise<{ runId: string; spans: RunSpanRecord[] }> {
  return request(`/ops/runs/${encodeURIComponent(runId)}/spans`);
}

export type OtelTraceSpan = {
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  serviceName: string;
  status: "unset" | "ok" | "error";
  statusMessage: string | null;
  depth: number;
  offsetMs: number;
  durationMs: number;
  attributes: Record<string, string | number | boolean>;
};

export type OtelTraceSummary = {
  traceId: string;
  rootName: string;
  serviceName: string;
  startedAt: string;
  startMs: number;
  durationMs: number;
  spanCount: number;
  hasError: boolean;
  spans: OtelTraceSpan[];
};

export function fetchOtelTraces(limit = 30): Promise<{ enabled: boolean; traces: OtelTraceSummary[] }> {
  return request(`/ops/otel/traces?limit=${limit}`);
}

export function exportVersionedWorkflowRun(
  runId: string,
  options?: { workspaceDir?: string; category?: string },
): Promise<{
  path: string;
  filename: string;
  category: string;
  version: number;
  bytes: number;
}> {
  return request(`/export/workflow-run/${encodeURIComponent(runId)}`, {
    method: "POST",
    body: JSON.stringify({
      workspaceDir: options?.workspaceDir,
      category: options?.category ?? "icerik",
      versioned: true,
    }),
  });
}

export function fetchInterruptedRuns(): Promise<{ runs: InterruptedRunView[] }> {
  return request("/orchestrator/runs/interrupted");
}

export function resumeInterruptedRun(
  runId: string,
  approved = true,
): Promise<{ ok: boolean; runId: string }> {
  return request(`/orchestrator/runs/${encodeURIComponent(runId)}/resume`, {
    method: "POST",
    body: JSON.stringify({ approved }),
  });
}

export type RoleInboxStatus =
  | "pending"
  | "in_progress"
  | "needs_approval"
  | "completed"
  | "rejected"
  | "failed";

export type RoleInboxItem = {
  id: string;
  agentId: string;
  agentName: string | null;
  title: string;
  description: string;
  status: RoleInboxStatus;
  priority: "low" | "normal" | "high";
  sourceType: string;
  sourceId: string | null;
  workflowId: string | null;
  jobId: string | null;
  output: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

export type RoleInboxCounts = Record<
  string,
  { pending: number; needsApproval: number; inProgress: number; total: number }
>;

export function fetchEmployeeInbox(params?: {
  agentId?: string;
  status?: RoleInboxStatus;
}): Promise<{ items: RoleInboxItem[]; countsByAgent: RoleInboxCounts }> {
  const q = new URLSearchParams();
  if (params?.agentId) q.set("agentId", params.agentId);
  if (params?.status) q.set("status", params.status);
  const qs = q.toString();
  return request(`/employees/inbox${qs ? `?${qs}` : ""}`);
}

export function createEmployeeInboxItem(payload: {
  agentId: string;
  title: string;
  description?: string;
  priority?: "low" | "normal" | "high";
  requiresApproval?: boolean;
  enqueue?: boolean;
}): Promise<{ item: RoleInboxItem; job: unknown }> {
  return request("/employees/inbox", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function approveEmployeeInboxItem(
  id: string,
  approved: boolean,
): Promise<{ item: RoleInboxItem; job: unknown }> {
  return request(`/employees/inbox/${encodeURIComponent(id)}/approve`, {
    method: "POST",
    body: JSON.stringify({ approved }),
  });
}

export function updateEmployeeInboxStatus(
  id: string,
  status: RoleInboxStatus,
  output?: string,
): Promise<{ item: RoleInboxItem }> {
  return request(`/employees/inbox/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ status, output }),
  });
}

export function deleteEmployeeInboxItem(id: string): Promise<{ ok: boolean }> {
  return request(`/employees/inbox/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
