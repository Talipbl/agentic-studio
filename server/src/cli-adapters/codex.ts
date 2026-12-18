import { execQuick, findBinary, spawnStream } from "./process.ts";
import type { CliRunEvent, CliRunInput, CliToolAdapter, CliToolStatus } from "./types.ts";

const LOGIN_HINT = "Terminalde 'codex login' çalıştırıp ChatGPT hesabınızla giriş yapın.";

export const codexAdapter: CliToolAdapter = {
  id: "codex",
  name: "Codex",
  description: "OpenAI Codex CLI — ChatGPT oturumuyla kodlama görevleri çalıştırır.",
  binary: "codex",
  optional: false,
  loginHint: LOGIN_HINT,

  async checkStatus(): Promise<CliToolStatus> {
    const binaryPath = await findBinary("codex", "MAR_CODEX_BIN");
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
        detail: "codex komutu PATH üzerinde bulunamadı.",
        loginHint: LOGIN_HINT,
        binaryPath: null,
      };
    }

    const res = await execQuick(binaryPath, ["login", "status"]);
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    const lower = combined.toLowerCase();
    const unauth =
      lower.includes("not logged in") ||
      lower.includes("unauthenticated") ||
      lower.includes("login required") ||
      res.exitCode !== 0;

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
        detail: combined || "Codex kurulu ancak oturum açılmamış.",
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
      detail: combined || "ChatGPT oturumu aktif.",
      loginHint: LOGIN_HINT,
      binaryPath,
    };
  },

  async *run(input: CliRunInput): AsyncGenerator<CliRunEvent> {
    const status = await this.checkStatus();
    if (!status.installed || !status.binaryPath) {
      yield { type: "error", message: `Codex kurulu değil. ${LOGIN_HINT}` };
      return;
    }
    if (!status.authenticated) {
      yield { type: "error", message: `Codex için giriş gerekli. ${LOGIN_HINT}` };
      return;
    }

    yield* spawnStream(status.binaryPath, ["exec", "--skip-git-repo-check", "-"], {
      cwd: input.workspaceDir,
      stdinText: input.prompt,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
  },
};
