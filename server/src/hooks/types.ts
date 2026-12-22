export const HOOK_EVENT_NAMES = [
  "beforeSubmitPrompt",
  "preToolUse",
  "postToolUse",
  "postToolUseFailure",
  "beforeShellExecution",
  "afterShellExecution",
  "beforeReadFile",
  "afterFileEdit",
  "beforeCliRun",
  "afterCliRun",
  "subagentStart",
  "subagentStop",
  "stop",
] as const;

export type HookEventName = (typeof HOOK_EVENT_NAMES)[number];

export type HookPermission = "allow" | "deny" | "ask";

export type HookScope = "user" | "project";

export type HookDefinition = {
  command: string;
  type?: "command";
  timeout?: number;
  matcher?: string;
  failClosed?: boolean;
};

export type HooksFileSchema = {
  version: 1;
  hooks: Partial<Record<HookEventName, HookDefinition[]>>;
};

export type CompiledHook = {
  scope: HookScope;
  rootDir: string;
  event: HookEventName;
  command: string;
  argv: string[];
  timeoutMs: number;
  matcher: RegExp | null;
  failClosed: boolean;
};

export type HookConfigLoadResult = {
  hooks: CompiledHook[];
  errors: string[];
};

export type HookContext = {
  workspaceDir: string;
  sessionId?: string | null;
  chatId?: string | null;
  runId?: string | null;
  agentId?: string | null;
  signal?: AbortSignal;
};

export type HookOutput = {
  permission?: HookPermission;
  user_message?: string;
  agent_message?: string;
  updated_input?: Record<string, unknown>;
  updated_prompt?: string;
  additional_context?: string;
};

export type HookRunResult = {
  ok: boolean;
  permission: HookPermission;
  userMessage?: string;
  agentMessage?: string;
  updatedInput?: Record<string, unknown>;
  updatedPrompt?: string;
  additionalContext?: string;
  error?: string;
};

export type HookDispatchResult = {
  permission: HookPermission;
  userMessage?: string;
  agentMessage?: string;
  updatedInput?: Record<string, unknown>;
  updatedPrompt?: string;
  additionalContexts: string[];
  errors: string[];
  ranCount: number;
};
