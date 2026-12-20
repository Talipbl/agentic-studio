import { execQuick, findBinary, spawnStream } from "./process.ts";
import type { CliRunEvent, CliRunInput, CliToolAdapter, CliToolStatus } from "./types.ts";

const LOGIN_HINT =
  "Terminalde 'agy login' komutunu çalıştırıp tarayıcıdan Google / Antigravity hesabınızla giriş yapın.";

// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /\u001b\[[0-9;]*[a-zA-Z]/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, "");
}

function parseAgyModels(stdout: string): string[] {
  const models: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of stripAnsi(stdout).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("Fetching")) {
      continue;
    }
    const token = line.split(/\t|\s+/)[0]?.trim();
    if (token && /^[a-zA-Z0-9][a-zA-Z0-9._-]+$/.test(token) && !seen.has(token)) {
      seen.add(token);
      models.push(token);
    }
  }
  return models;
}

export const antigravityAdapter: CliToolAdapter = {
  id: "antigravity",
  name: "Antigravity CLI (agy)",
  description:
    "Resmi Google Antigravity CLI ('agy') — Gemini ve Claude modelleriyle yerel oturumlu ajanlı görevler yürütür.",
  binary: "agy",
  optional: false,
  loginHint: LOGIN_HINT,

  async listModels(): Promise<string[]> {
    const binaryPath = await findBinary("agy", "MAR_AGY_BIN");
    if (!binaryPath) {
      return [];
    }
    const res = await execQuick(binaryPath, ["models"], 10_000);
    if (res.exitCode !== 0 || !res.stdout) {
      return [];
    }
    return parseAgyModels(res.stdout);
  },

  async checkStatus(): Promise<CliToolStatus> {
    const binaryPath = await findBinary("agy", "MAR_AGY_BIN");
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
        detail: "Antigravity CLI ('agy') kurulu değil.",
        loginHint:
          "PowerShell'de: irm https://antigravity.google/cli/install.ps1 | iex çalıştırıp 'agy login' yapın.",
        binaryPath: null,
        models: [],
      };
    }

    const res = await execQuick(binaryPath, ["models"], 10_000);
    const combined = stripAnsi(`${res.stdout}\n${res.stderr}`).trim();
    const lower = combined.toLowerCase();
    const models = res.exitCode === 0 ? parseAgyModels(res.stdout) : [];
    const unauth =
      res.exitCode !== 0 ||
      lower.includes("not logged in") ||
      lower.includes("authentication required") ||
      lower.includes("unauthenticated");

    if (unauth || models.length === 0) {
      return {
        id: this.id,
        name: this.name,
        description: this.description,
        binary: this.binary,
        optional: this.optional,
        state: "auth_required",
        installed: true,
        authenticated: false,
        detail: combined || "Antigravity CLI kurulu ancak oturum açılmamış.",
        loginHint: LOGIN_HINT,
        binaryPath,
        models: [],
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
      detail: `Antigravity oturumu aktif (${models.length} model kullanılabilir).`,
      loginHint: LOGIN_HINT,
      binaryPath,
      models,
    };
  },

  async *run(input: CliRunInput): AsyncGenerator<CliRunEvent> {
    const status = await this.checkStatus();
    if (!status.installed || !status.binaryPath) {
      yield { type: "error", message: `Antigravity CLI kurulu değil. ${status.loginHint}` };
      return;
    }
    if (!status.authenticated) {
      yield { type: "error", message: `Antigravity CLI için giriş gerekli. ${LOGIN_HINT}` };
      return;
    }

    const args = ["--output-format", "text"];
    if (input.model?.trim()) {
      args.push("--model", input.model.trim());
    }
    if (input.mode === "plan") {
      args.push("--mode", "plan");
    }
    args.push("-p", input.prompt);

    for await (const ev of spawnStream(status.binaryPath, args, {
      cwd: input.workspaceDir,
      signal: input.signal,
      timeoutMs: input.timeoutMs ?? 240_000,
    })) {
      yield ev;
    }
  },
};
