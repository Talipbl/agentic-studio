import type { ToolName } from "../agents.ts";
import type { ToolExecutionResult } from "../tools.ts";
import { dispatchHook } from "./dispatch.ts";
import type { HookContext, HookPermission } from "./types.ts";

export type PreToolHookResult = {
  permission: HookPermission;
  args: Record<string, unknown>;
  userMessage?: string;
  agentMessage?: string;
  additionalContexts: string[];
  errors: string[];
};

export type PostToolHookResult = {
  additionalContexts: string[];
  errors: string[];
};

export async function runPreToolHooks(
  toolName: ToolName,
  args: Record<string, unknown>,
  ctx: HookContext,
): Promise<PreToolHookResult> {
  let effectiveArgs = { ...args };
  let permission: HookPermission = "allow";
  let userMessage: string | undefined;
  let agentMessage: string | undefined;
  const additionalContexts: string[] = [];
  const errors: string[] = [];

  const pre = await dispatchHook(
    "preToolUse",
    ctx,
    { tool_name: toolName, tool_input: effectiveArgs },
    toolName,
  );
  errors.push(...pre.errors);
  additionalContexts.push(...pre.additionalContexts);
  if (pre.updatedInput) {
    effectiveArgs = pre.updatedInput;
  }
  if (pre.permission === "deny") {
    return {
      permission: "deny",
      args: effectiveArgs,
      userMessage: pre.userMessage,
      agentMessage: pre.agentMessage ?? pre.userMessage,
      additionalContexts,
      errors,
    };
  }
  if (pre.permission === "ask") {
    permission = "ask";
    userMessage = pre.userMessage;
    agentMessage = pre.agentMessage;
  }

  if (toolName === "run_terminal") {
    const command = typeof effectiveArgs.command === "string" ? effectiveArgs.command : "";
    const shellPre = await dispatchHook(
      "beforeShellExecution",
      ctx,
      { tool_name: toolName, command, tool_input: effectiveArgs },
      command,
    );
    errors.push(...shellPre.errors);
    additionalContexts.push(...shellPre.additionalContexts);
    if (shellPre.updatedInput) {
      effectiveArgs = shellPre.updatedInput;
    }
    if (shellPre.permission === "deny") {
      return {
        permission: "deny",
        args: effectiveArgs,
        userMessage: shellPre.userMessage ?? userMessage,
        agentMessage: shellPre.agentMessage ?? shellPre.userMessage ?? agentMessage,
        additionalContexts,
        errors,
      };
    }
    if (shellPre.permission === "ask") {
      permission = "ask";
      if (shellPre.userMessage) userMessage = shellPre.userMessage;
      if (shellPre.agentMessage) agentMessage = shellPre.agentMessage;
    }
  } else if (toolName === "read_file") {
    const filePath = typeof effectiveArgs.path === "string" ? effectiveArgs.path : "";
    const readPre = await dispatchHook(
      "beforeReadFile",
      ctx,
      { tool_name: toolName, file_path: filePath, tool_input: effectiveArgs },
      toolName,
    );
    errors.push(...readPre.errors);
    additionalContexts.push(...readPre.additionalContexts);
    if (readPre.updatedInput) {
      effectiveArgs = readPre.updatedInput;
    }
    if (readPre.permission === "deny") {
      return {
        permission: "deny",
        args: effectiveArgs,
        userMessage: readPre.userMessage ?? userMessage,
        agentMessage: readPre.agentMessage ?? readPre.userMessage ?? agentMessage,
        additionalContexts,
        errors,
      };
    }
    if (readPre.permission === "ask") {
      permission = "ask";
      if (readPre.userMessage) userMessage = readPre.userMessage;
      if (readPre.agentMessage) agentMessage = readPre.agentMessage;
    }
  }

  return {
    permission,
    args: effectiveArgs,
    userMessage,
    agentMessage,
    additionalContexts,
    errors,
  };
}

export async function runPostToolHooks(
  toolName: ToolName,
  args: Record<string, unknown>,
  result: ToolExecutionResult,
  ctx: HookContext,
): Promise<PostToolHookResult> {
  const additionalContexts: string[] = [];
  const errors: string[] = [];

  const postEvent = result.ok ? "postToolUse" : "postToolUseFailure";
  const post = await dispatchHook(
    postEvent,
    ctx,
    {
      tool_name: toolName,
      tool_input: args,
      tool_output: result.output,
      ok: result.ok,
    },
    toolName,
  );
  errors.push(...post.errors);
  additionalContexts.push(...post.additionalContexts);

  if (toolName === "run_terminal") {
    const command = typeof args.command === "string" ? args.command : "";
    const shellPost = await dispatchHook(
      "afterShellExecution",
      ctx,
      {
        tool_name: toolName,
        command,
        tool_input: args,
        tool_output: result.output,
        ok: result.ok,
      },
      command,
    );
    errors.push(...shellPost.errors);
    additionalContexts.push(...shellPost.additionalContexts);
  } else if (toolName === "write_file" && result.ok) {
    const filePath = typeof args.path === "string" ? args.path : "";
    const editPost = await dispatchHook(
      "afterFileEdit",
      ctx,
      {
        tool_name: toolName,
        file_path: filePath,
        tool_input: args,
        tool_output: result.output,
      },
      toolName,
    );
    errors.push(...editPost.errors);
    additionalContexts.push(...editPost.additionalContexts);
  }

  return { additionalContexts, errors };
}
