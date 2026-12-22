import { randomUUID } from "node:crypto";
import type { ToolName } from "./agents.ts";

type PendingApproval = {
  id: string;
  chatId: string;
  toolName: ToolName;
  args: Record<string, unknown>;
  summary: string;
  createdAt: string;
  resolve: (approved: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type PendingApprovalView = {
  id: string;
  chatId: string;
  toolName: ToolName;
  args: Record<string, unknown>;
  summary: string;
  createdAt: string;
};

const APPROVAL_TIMEOUT_MS = 5 * 60_000;
const pending = new Map<string, PendingApproval>();

export function describeApproval(toolName: ToolName, args: Record<string, unknown>): string {
  if (toolName === "write_file") {
    const path = typeof args.path === "string" ? args.path : "(bilinmeyen yol)";
    return `Dosya yaz: ${path}`;
  }
  if (toolName === "run_terminal") {
    const command = typeof args.command === "string" ? args.command : "(boş komut)";
    return `Terminal komutu: ${command}`;
  }
  if (toolName === "open_new_chat") {
    const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : "Yeni sohbet";
    return `Yeni sohbet penceresi aç: "${title}"`;
  }
  if (toolName === "update_agent_instructions") {
    const target =
      typeof args.agentName === "string" && args.agentName.trim()
        ? args.agentName.trim()
        : typeof args.agentId === "string" && args.agentId.trim()
          ? args.agentId.trim()
          : "(bilinmeyen ajan)";
    return `Ajan talimatını düzenle: ${target}`;
  }
  return `Araç çalıştır: ${toolName}`;
}

export function requestApproval(input: {
  id?: string;
  chatId: string;
  toolName: ToolName;
  args: Record<string, unknown>;
  signal: AbortSignal;
}): { id: string; promise: Promise<boolean> } {
  const id = input.id?.trim() || randomUUID();

  const promise = new Promise<boolean>((resolve) => {
    const finish = (approved: boolean) => {
      const entry = pending.get(id);
      if (!entry) {
        return;
      }
      clearTimeout(entry.timer);
      pending.delete(id);
      resolve(approved);
    };

    const timer = setTimeout(() => finish(false), APPROVAL_TIMEOUT_MS);

    if (input.signal.aborted) {
      clearTimeout(timer);
      resolve(false);
      return;
    }

    input.signal.addEventListener("abort", () => finish(false), { once: true });

    pending.set(id, {
      id,
      chatId: input.chatId,
      toolName: input.toolName,
      args: input.args,
      summary: describeApproval(input.toolName, input.args),
      createdAt: new Date().toISOString(),
      resolve: finish,
      timer,
    });
  });

  return { id, promise };
}

export function listPendingApprovals(): PendingApprovalView[] {
  return Array.from(pending.values()).map((item) => ({
    id: item.id,
    chatId: item.chatId,
    toolName: item.toolName,
    args: item.args,
    summary: item.summary,
    createdAt: item.createdAt,
  }));
}

export function resolveApproval(id: string, approved: boolean): boolean {
  const entry = pending.get(id);
  if (!entry) {
    return false;
  }
  entry.resolve(approved);
  return true;
}
