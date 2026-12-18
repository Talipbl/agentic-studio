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

export type CliRunInput = {
  prompt: string;
  workspaceDir: string;
  signal: AbortSignal;
  timeoutMs?: number;
};

export type CliRunEvent =
  | { type: "delta"; text: string }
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
  run(input: CliRunInput): AsyncGenerator<CliRunEvent>;
}
