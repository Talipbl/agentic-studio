import { loadHooksConfig } from "./config.ts";
import { runCommandHook } from "./runner.ts";
import type { HookContext, HookDispatchResult, HookEventName, HookPermission } from "./types.ts";

export async function dispatchHook(
  event: HookEventName,
  ctx: HookContext,
  eventPayload: Record<string, unknown>,
  matchTarget = "",
): Promise<HookDispatchResult> {
  const loaded = loadHooksConfig(ctx.workspaceDir);
  const errors = [...loaded.errors];
  for (const err of loaded.errors) {
    console.warn("[hooks]", err);
  }

  const matching = loaded.hooks.filter((hook) => {
    if (hook.event !== event) return false;
    if (hook.matcher && !hook.matcher.test(matchTarget)) return false;
    return true;
  });

  if (matching.length === 0) {
    return {
      permission: "allow",
      additionalContexts: [],
      errors,
      ranCount: 0,
    };
  }

  let permission: HookPermission = "allow";
  let userMessage: string | undefined;
  let agentMessage: string | undefined;
  let updatedInput: Record<string, unknown> | undefined;
  let updatedPrompt: string | undefined;
  const additionalContexts: string[] = [];
  let ranCount = 0;

  let currentPayload: Record<string, unknown> = {
    hook_event_name: event,
    workspace_dir: ctx.workspaceDir,
    session_id: ctx.sessionId ?? null,
    chat_id: ctx.chatId ?? null,
    run_id: ctx.runId ?? null,
    agent_id: ctx.agentId ?? null,
    ...eventPayload,
  };

  for (const hook of matching) {
    ranCount += 1;
    const res = await runCommandHook(hook, currentPayload, ctx.signal);
    if (res.error) {
      errors.push(res.error);
      console.warn("[hooks]", res.error);
    }
    if (res.additionalContext) {
      additionalContexts.push(res.additionalContext);
    }
    if (res.updatedInput) {
      updatedInput = res.updatedInput;
      currentPayload = { ...currentPayload, tool_input: res.updatedInput };
    }
    if (res.updatedPrompt !== undefined) {
      updatedPrompt = res.updatedPrompt;
      currentPayload = { ...currentPayload, prompt: res.updatedPrompt };
    }

    if (res.permission === "deny") {
      return {
        permission: "deny",
        userMessage: res.userMessage ?? userMessage,
        agentMessage: res.agentMessage ?? res.userMessage ?? agentMessage,
        updatedInput,
        updatedPrompt,
        additionalContexts,
        errors,
        ranCount,
      };
    }

    if (res.permission === "ask") {
      permission = "ask";
      if (res.userMessage) userMessage = res.userMessage;
      if (res.agentMessage) agentMessage = res.agentMessage;
    }
  }

  return {
    permission,
    userMessage,
    agentMessage,
    updatedInput,
    updatedPrompt,
    additionalContexts,
    errors,
    ranCount,
  };
}
