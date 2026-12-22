import type { StepTelemetry } from "../supervisor.ts";

export type ActiveRunHandle = {
  runController: AbortController;
  stepControllers: Map<number, AbortController>;
  deliverUserMessage?: (
    message: string,
  ) => Promise<{ ok: boolean; action: string; reply: string }>;
  getTelemetry?: () => StepTelemetry[];
};

const activeRuns = new Map<string, ActiveRunHandle>();

export function registerActiveOrchestrationRun(runId: string, handle: ActiveRunHandle): void {
  activeRuns.set(runId, handle);
}

export function unregisterActiveOrchestrationRun(runId: string): void {
  activeRuns.delete(runId);
}

export function cancelOrchestrationRun(runId: string): boolean {
  const handle = activeRuns.get(runId);
  if (!handle) return false;
  handle.runController.abort("user_stop");
  for (const ctrl of handle.stepControllers.values()) {
    ctrl.abort("user_stop");
  }
  return true;
}

export function cancelOrchestrationStep(runId: string, stepIndex: number): boolean {
  const handle = activeRuns.get(runId);
  if (!handle) return false;
  const ctrl = handle.stepControllers.get(stepIndex);
  if (!ctrl) return false;
  ctrl.abort("step_stop");
  return true;
}

export async function sendMessageToActiveRun(
  runId: string,
  message: string,
): Promise<{ ok: boolean; action: string; reply: string } | null> {
  const handle = activeRuns.get(runId);
  if (!handle || !handle.deliverUserMessage) return null;
  return handle.deliverUserMessage(message);
}

export function getActiveRunTelemetry(runId: string): StepTelemetry[] | null {
  const handle = activeRuns.get(runId);
  if (!handle || !handle.getTelemetry) return null;
  return handle.getTelemetry();
}
