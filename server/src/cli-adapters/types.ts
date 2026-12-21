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

export type CliRunMode = "agent" | "plan" | "ask";

export type CliRunInput = {
  prompt: string;
  workspaceDir: string;
  signal: AbortSignal;
  timeoutMs?: number;
  model?: string | null;
  mode?: CliRunMode;
  sessionId?: string | null;
};

export type CliRunEvent =
  | { type: "session"; sessionId: string }
  | { type: "delta"; text: string }
  | { type: "activity"; text: string }
  | { type: "raw"; stream: "stdout" | "stderr"; text: string }
  | { type: "stderr"; text: string }
  | { type: "done"; exitCode: number; output: string }
  | { type: "error"; message: string };

export interface CliToolAdapter {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly binary: string;
  readonly optional: boolean;
  readonly loginHint: string;
  checkStatus(): Promise<CliToolStatus>;
  listModels?(): Promise<string[]>;
  run(input: CliRunInput): AsyncGenerator<CliRunEvent>;
}
