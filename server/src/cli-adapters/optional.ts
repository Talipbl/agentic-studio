import { execQuick, findBinary, spawnStream } from "./process.ts";
import type { CliRunEvent, CliRunInput, CliToolAdapter, CliToolStatus } from "./types.ts";

type OptionalToolConfig = {
  id: string;
  name: string;
  description: string;
  binary: string;
  envOverrideKey: string;
  loginHint: string;
  statusArgs: string[];
  isUnauthenticated: (exitCode: number | null, combined: string) => boolean;
  buildRunArgs: (prompt: string) => { args: string[]; stdinText?: string };
};

function createOptionalAdapter(config: OptionalToolConfig): CliToolAdapter {
  return {
    id: config.id,
    name: config.name,
    description: config.description,
    binary: config.binary,
    optional: true,
    loginHint: config.loginHint,

    async checkStatus(): Promise<CliToolStatus> {
      const binaryPath = await findBinary(config.binary, config.envOverrideKey);
      if (!binaryPath) {
        return {
          id: config.id,
          name: config.name,
          description: config.description,
          binary: config.binary,
          optional: true,
          state: "missing",
          installed: false,
          authenticated: false,
          detail: `${config.binary} komutu PATH üzerinde bulunamadı.`,
          loginHint: config.loginHint,
          binaryPath: null,
        };
      }

      const res = await execQuick(binaryPath, config.statusArgs);
      const combined = `${res.stdout}\n${res.stderr}`.trim();
      if (config.isUnauthenticated(res.exitCode, combined)) {
        return {
          id: config.id,
          name: config.name,
          description: config.description,
          binary: config.binary,
          optional: true,
          state: "auth_required",
          installed: true,
          authenticated: false,
          detail: combined || `${config.name} kurulu ancak giriş yapılmamış.`,
          loginHint: config.loginHint,
          binaryPath,
        };
      }

      return {
        id: config.id,
        name: config.name,
        description: config.description,
        binary: config.binary,
        optional: true,
        state: "ready",
        installed: true,
        authenticated: true,
        detail: combined || `${config.name} kullanıma hazır.`,
        loginHint: config.loginHint,
        binaryPath,
      };
    },

    async *run(input: CliRunInput): AsyncGenerator<CliRunEvent> {
      const status = await this.checkStatus();
      if (!status.installed || !status.binaryPath) {
        yield { type: "error", message: `${config.name} kurulu değil. ${config.loginHint}` };
        return;
      }
      if (!status.authenticated) {
        yield { type: "error", message: `${config.name} için giriş gerekli. ${config.loginHint}` };
        return;
      }

      const spec = config.buildRunArgs(input.prompt);
      yield* spawnStream(status.binaryPath, spec.args, {
        cwd: input.workspaceDir,
        stdinText: spec.stdinText,
        signal: input.signal,
        timeoutMs: input.timeoutMs,
      });
    },
  };
}

const defaultUnauth = (exitCode: number | null, combined: string) => {
  const lower = combined.toLowerCase();
  return (
    exitCode !== 0 ||
    lower.includes("not logged in") ||
    lower.includes("unauthenticated") ||
    lower.includes("no credentials") ||
    lower.includes("login required")
  );
};

export const copilotAdapter = createOptionalAdapter({
  id: "copilot",
  name: "Copilot CLI",
  description: "GitHub Copilot CLI — makine GitHub oturumuyla çalışır.",
  binary: "copilot",
  envOverrideKey: "MAR_COPILOT_BIN",
  loginHint: "Terminalde 'copilot login' komutunu çalıştırın.",
  statusArgs: ["auth", "status"],
  isUnauthenticated: defaultUnauth,
  buildRunArgs: (prompt) => ({ args: ["-p", prompt] }),
});

export const opencodeAdapter = createOptionalAdapter({
  id: "opencode",
  name: "OpenCode",
  description: "OpenCode CLI — 'opencode run' ile görev yürütür.",
  binary: "opencode",
  envOverrideKey: "MAR_OPENCODE_BIN",
  loginHint: "Terminalde 'opencode auth login' komutunu çalıştırın.",
  statusArgs: ["auth", "list"],
  isUnauthenticated: (exitCode, combined) =>
    defaultUnauth(exitCode, combined) || combined.toLowerCase().includes("0 credentials"),
  buildRunArgs: (prompt) => ({ args: ["run", prompt] }),
});

export const antigravityAdapter = createOptionalAdapter({
  id: "antigravity",
  name: "Antigravity CLI",
  description: "Antigravity CLI ('agy -p') — makine oturumuyla çalışır.",
  binary: "agy",
  envOverrideKey: "MAR_AGY_BIN",
  loginHint: "Antigravity CLI'yi kurup oturum açın.",
  statusArgs: ["auth", "status"],
  isUnauthenticated: defaultUnauth,
  buildRunArgs: (prompt) => ({ args: ["-p", prompt] }),
});

export const cursorAgentAdapter = createOptionalAdapter({
  id: "cursor-agent",
  name: "Cursor CLI / SDK",
  description: "Cursor Agent CLI — Cursor oturumuyla headless görev yürütür.",
  binary: "cursor-agent",
  envOverrideKey: "MAR_CURSOR_AGENT_BIN",
  loginHint: "Terminalde 'cursor-agent login' komutunu çalıştırın.",
  statusArgs: ["status"],
  isUnauthenticated: defaultUnauth,
  buildRunArgs: (prompt) => ({ args: ["-p", prompt] }),
});

export const OPTIONAL_ADAPTERS: CliToolAdapter[] = [
  copilotAdapter,
  opencodeAdapter,
  antigravityAdapter,
  cursorAgentAdapter,
];
