import { execQuick, findBinary, spawnStream } from "./process.ts";
import type { CliRunEvent, CliRunInput, CliToolAdapter, CliToolStatus } from "./types.ts";

const LOGIN_HINT = "Terminalde 'claude auth login' komutunu çalıştırıp giriş yapın.";

export const claudeAdapter: CliToolAdapter = {
  id: "claude",
  name: "Claude Code",
  description: "Anthropic Claude Code CLI — makine oturumuyla 'claude -p' üzerinden çalışır.",
  binary: "claude",
  optional: false,
  loginHint: LOGIN_HINT,

  async checkStatus(): Promise<CliToolStatus> {
    const binaryPath = await findBinary("claude", "MAR_CLAUDE_BIN");
    if (!binaryPath) {
      return {
        id: this.id,
        name: this.name,
        description: this.description,
        binary: this.binary,
        optional: this.optional,
        state: "missing",
        installed: false,
        authenticated: false,
        detail: "claude komutu PATH üzerinde bulunamadı.",
        loginHint: LOGIN_HINT,
        binaryPath: null,
      };
    }

    const res = await execQuick(binaryPath, ["auth", "status", "--text"]);
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    const lower = combined.toLowerCase();
    const unauth =
      res.exitCode !== 0 ||
      lower.includes("not logged in") ||
      lower.includes("logged in: false") ||
      lower.includes('"loggedin":false') ||
      lower.includes("unauthenticated");

    if (unauth) {
      return {
        id: this.id,
        name: this.name,
        description: this.description,
        binary: this.binary,
        optional: this.optional,
        state: "auth_required",
        installed: true,
        authenticated: false,
        detail: combined || "Claude Code kurulu ancak oturum açılmamış.",
        loginHint: LOGIN_HINT,
        binaryPath,
      };
    }

    return {
      id: this.id,
      name: this.name,
      description: this.description,
      binary: this.binary,
      optional: this.optional,
      state: "ready",
      installed: true,
      authenticated: true,
      detail: combined || "Claude Code oturumu aktif.",
      loginHint: LOGIN_HINT,
      binaryPath,
    };
  },

  async *run(input: CliRunInput): AsyncGenerator<CliRunEvent> {
    const status = await this.checkStatus();
    if (!status.installed || !status.binaryPath) {
      yield { type: "error", message: `Claude Code kurulu değil. ${LOGIN_HINT}` };
      return;
    }
    if (!status.authenticated) {
      yield { type: "error", message: `Claude Code için giriş gerekli. ${LOGIN_HINT}` };
      return;
    }

    yield* spawnStream(status.binaryPath, ["-p", "--output-format", "text"], {
      cwd: input.workspaceDir,
      stdinText: input.prompt,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
  },
};
