import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveDatabasePath } from "../db.ts";
import {
  HOOK_EVENT_NAMES,
  type CompiledHook,
  type HookConfigLoadResult,
  type HookDefinition,
  type HookEventName,
  type HookScope,
} from "./types.ts";

const VALID_EVENTS = new Set<string>(HOOK_EVENT_NAMES);
const DEFAULT_TIMEOUT_SEC = 10;
const MAX_TIMEOUT_SEC = 120;

const INTERPRETER_NAMES = new Set([
  "node",
  "node.exe",
  "tsx",
  "tsx.cmd",
  "python",
  "python.exe",
  "python3",
  "python3.exe",
  "py",
  "py.exe",
  "bash",
  "bash.exe",
  "sh",
  "pwsh",
  "pwsh.exe",
  "powershell",
  "powershell.exe",
]);

export function resolveUserHooksRoot(): string {
  if (process.env.MAR_USER_HOOKS_DIR && process.env.MAR_USER_HOOKS_DIR.trim()) {
    return resolve(process.env.MAR_USER_HOOKS_DIR.trim());
  }
  return dirname(resolveDatabasePath());
}

export function resolveUserHooksPath(): string {
  return join(resolveUserHooksRoot(), "hooks.json");
}

export function resolveProjectHooksPath(workspaceDir: string): string {
  return join(resolve(workspaceDir), ".agentic", "hooks.json");
}

export function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === "\\" && quote === '"' && i + 1 < command.length && command[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }

  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function isInsideRoot(rootDir: string, targetPath: string): boolean {
  const root = resolve(rootDir);
  const resolved = resolve(root, targetPath);
  const rel = relative(root, resolved);
  if (!rel) return true;
  if (rel.startsWith("..") || rel.includes(`..${sep}`) || isAbsolute(rel)) {
    return false;
  }
  return true;
}

function looksLikePathToken(token: string): boolean {
  return (
    token.includes("/") ||
    token.includes("\\") ||
    token.startsWith(".") ||
    /\.(js|mjs|cjs|ts|mts|cts|py|sh|cmd|bat|ps1)$/i.test(token)
  );
}

export function validateHookCommand(
  command: string,
  rootDir: string,
): { ok: true; argv: string[] } | { ok: false; error: string } {
  const argv = tokenizeCommand(command.trim());
  if (argv.length === 0) {
    return { ok: false, error: "Hook komutu boş olamaz." };
  }

  const [executable, ...args] = argv;
  const exeLower = executable.toLowerCase();

  if (looksLikePathToken(executable)) {
    if (!isInsideRoot(rootDir, executable)) {
      return {
        ok: false,
        error: `Hook komut yolu izin verilen klasör dışına çıkamaz: ${executable}`,
      };
    }
  } else if (INTERPRETER_NAMES.has(exeLower)) {
    const scriptArg = args.find((arg) => !arg.startsWith("-"));
    if (scriptArg && looksLikePathToken(scriptArg) && !isInsideRoot(rootDir, scriptArg)) {
      return {
        ok: false,
        error: `Hook script yolu izin verilen klasör dışına çıkamaz: ${scriptArg}`,
      };
    }
  }

  return { ok: true, argv };
}

function loadSingleHooksFile(
  filePath: string,
  scope: HookScope,
  rootDir: string,
): HookConfigLoadResult {
  const hooks: CompiledHook[] = [];
  const errors: string[] = [];

  if (!existsSync(filePath)) {
    return { hooks, errors };
  }

  let parsed: unknown;
  try {
    const raw = readFileSync(filePath, "utf8");
    parsed = JSON.parse(raw);
  } catch (err) {
    errors.push(
      `Hook dosyası okunamadı (${filePath}): ${err instanceof Error ? err.message : String(err)}`,
    );
    return { hooks, errors };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    errors.push(`Geçersiz hook dosyası (${filePath}): kök nesne bekleniyor.`);
    return { hooks, errors };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.version !== 1) {
    errors.push(`Desteklenmeyen hook şema sürümü (${filePath}): version 1 bekleniyor.`);
    return { hooks, errors };
  }

  if (!obj.hooks || typeof obj.hooks !== "object" || Array.isArray(obj.hooks)) {
    errors.push(`Geçersiz hook dosyası (${filePath}): hooks alanı nesne olmalıdır.`);
    return { hooks, errors };
  }

  const hooksMap = obj.hooks as Record<string, unknown>;
  for (const [eventName, list] of Object.entries(hooksMap)) {
    if (!VALID_EVENTS.has(eventName)) {
      errors.push(`Bilinmeyen hook olayı (${filePath}): ${eventName}`);
      continue;
    }
    if (!Array.isArray(list)) {
      errors.push(`Hook listesi dizi olmalıdır (${filePath}): ${eventName}`);
      continue;
    }

    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i] as HookDefinition | null;
      if (!entry || typeof entry !== "object") {
        errors.push(`Geçersiz hook tanımı (${filePath}): ${eventName}[${i}]`);
        continue;
      }
      if (entry.type && entry.type !== "command") {
        errors.push(`Yalnızca "command" hook tipi desteklenir (${filePath}): ${eventName}[${i}]`);
        continue;
      }
      if (typeof entry.command !== "string" || !entry.command.trim()) {
        errors.push(`Hook command alanı boş (${filePath}): ${eventName}[${i}]`);
        continue;
      }

      const cmdCheck = validateHookCommand(entry.command, rootDir);
      if (!cmdCheck.ok) {
        errors.push(`${cmdCheck.error} (${filePath}: ${eventName}[${i}])`);
        continue;
      }

      let matcher: RegExp | null = null;
      if (typeof entry.matcher === "string" && entry.matcher.length > 0) {
        try {
          matcher = new RegExp(entry.matcher);
        } catch (err) {
          errors.push(
            `Geçersiz hook filtresi (${filePath}: ${eventName}[${i}]). Geçerli bir düzenli ifade girin.`,
          );
          continue;
        }
      }

      const timeoutSec =
        typeof entry.timeout === "number" && Number.isFinite(entry.timeout) && entry.timeout > 0
          ? Math.min(entry.timeout, MAX_TIMEOUT_SEC)
          : DEFAULT_TIMEOUT_SEC;

      hooks.push({
        scope,
        rootDir,
        event: eventName as HookEventName,
        command: entry.command.trim(),
        argv: cmdCheck.argv,
        timeoutMs: Math.round(timeoutSec * 1000),
        matcher,
        failClosed: entry.failClosed === true,
      });
    }
  }

  return { hooks, errors };
}

export function loadHooksConfig(workspaceDir: string): HookConfigLoadResult {
  const userRoot = resolveUserHooksRoot();
  const userResult = loadSingleHooksFile(resolveUserHooksPath(), "user", userRoot);

  const projectRoot = resolve(workspaceDir);
  const projectResult = loadSingleHooksFile(
    resolveProjectHooksPath(projectRoot),
    "project",
    projectRoot,
  );

  return {
    hooks: [...userResult.hooks, ...projectResult.hooks],
    errors: [...userResult.errors, ...projectResult.errors],
  };
}

export type HooksOverview = {
  workspaceDir: string;
  projectPath: string;
  userPath: string;
  projectExists: boolean;
  userExists: boolean;
  projectHooks: Partial<Record<HookEventName, HookDefinition[]>>;
  userHooks: Partial<Record<HookEventName, HookDefinition[]>>;
  errors: string[];
  availableEvents: readonly HookEventName[];
};

function readHooksMapSafe(filePath: string): Partial<Record<HookEventName, HookDefinition[]>> {
  if (!existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || !parsed.hooks || typeof parsed.hooks !== "object") {
      return {};
    }
    const result: Partial<Record<HookEventName, HookDefinition[]>> = {};
    for (const [ev, list] of Object.entries(parsed.hooks as Record<string, unknown>)) {
      if (!VALID_EVENTS.has(ev) || !Array.isArray(list)) continue;
      result[ev as HookEventName] = list
        .filter((item): item is HookDefinition => Boolean(item && typeof item === "object"))
        .map((item) => ({
          command: typeof item.command === "string" ? item.command : "",
          type: "command",
          ...(typeof item.matcher === "string" && item.matcher.length > 0
            ? { matcher: item.matcher }
            : {}),
          ...(typeof item.timeout === "number" && Number.isFinite(item.timeout) && item.timeout > 0
            ? { timeout: item.timeout }
            : {}),
          ...(item.failClosed === true ? { failClosed: true } : {}),
        }));
    }
    return result;
  } catch {
    return {};
  }
}

function hooksMapHasEntries(map: Partial<Record<HookEventName, HookDefinition[]>>): boolean {
  return Object.values(map).some((list) => (list?.length ?? 0) > 0);
}

export function getHooksOverview(workspaceDir?: string | null): HooksOverview {
  const projectRoot = workspaceDir?.trim() ? resolve(workspaceDir.trim()) : "";
  const projectPath = projectRoot ? resolveProjectHooksPath(projectRoot) : "";
  const userPath = resolveUserHooksPath();
  const loaded = projectRoot
    ? loadHooksConfig(projectRoot)
    : loadSingleHooksFile(userPath, "user", resolveUserHooksRoot());
  const projectHooks = projectPath ? readHooksMapSafe(projectPath) : {};
  const userHooks = readHooksMapSafe(userPath);

  return {
    workspaceDir: projectRoot,
    projectPath,
    userPath,
    projectExists: Boolean(projectPath && existsSync(projectPath) && hooksMapHasEntries(projectHooks)),
    userExists: existsSync(userPath) && hooksMapHasEntries(userHooks),
    projectHooks,
    userHooks,
    errors: loaded.errors,
    availableEvents: HOOK_EVENT_NAMES,
  };
}

export function compileSingleHook(
  scope: HookScope,
  rootDir: string,
  event: HookEventName,
  entry: HookDefinition,
): { ok: true; hook: CompiledHook } | { ok: false; error: string } {
  if (!VALID_EVENTS.has(event)) {
    return { ok: false, error: `Bilinmeyen hook olayı: ${String(event)}` };
  }
  if (!entry || typeof entry.command !== "string" || !entry.command.trim()) {
    return { ok: false, error: "Hook komutu boş olamaz." };
  }
  const cmdCheck = validateHookCommand(entry.command, rootDir);
  if (!cmdCheck.ok) {
    return { ok: false, error: cmdCheck.error };
  }
  let matcher: RegExp | null = null;
  if (typeof entry.matcher === "string" && entry.matcher.length > 0) {
    try {
      matcher = new RegExp(entry.matcher);
    } catch (err) {
      return {
        ok: false,
        error: "Geçersiz filtre ifadesi. Geçerli bir düzenli ifade girin.",
      };
    }
  }
  const timeoutSec =
    typeof entry.timeout === "number" && Number.isFinite(entry.timeout) && entry.timeout > 0
      ? Math.min(entry.timeout, MAX_TIMEOUT_SEC)
      : DEFAULT_TIMEOUT_SEC;

  return {
    ok: true,
    hook: {
      scope,
      rootDir,
      event,
      command: entry.command.trim(),
      argv: cmdCheck.argv,
      timeoutMs: Math.round(timeoutSec * 1000),
      matcher,
      failClosed: entry.failClosed === true,
    },
  };
}

export function saveHooksFile(input: {
  scope: HookScope;
  workspaceDir: string;
  hooks: Partial<Record<HookEventName, HookDefinition[]>>;
}): { ok: true; filePath: string } | { ok: false; error: string } {
  const rootDir =
    input.scope === "user" ? resolveUserHooksRoot() : resolve(input.workspaceDir);
  const filePath =
    input.scope === "user" ? resolveUserHooksPath() : resolveProjectHooksPath(rootDir);

  const cleaned: Partial<Record<HookEventName, HookDefinition[]>> = {};
  for (const [eventName, list] of Object.entries(input.hooks ?? {})) {
    if (!VALID_EVENTS.has(eventName)) {
      return { ok: false, error: `Bilinmeyen hook olayı: ${eventName}` };
    }
    if (!Array.isArray(list)) {
      return { ok: false, error: `Hook listesi dizi olmalıdır: ${eventName}` };
    }
    const validEntries: HookDefinition[] = [];
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i];
      const compiled = compileSingleHook(input.scope, rootDir, eventName as HookEventName, entry);
      if (!compiled.ok) {
        return { ok: false, error: `${eventName}[${i}]: ${compiled.error}` };
      }
      validEntries.push({
        command: entry.command.trim(),
        ...(typeof entry.matcher === "string" && entry.matcher.trim()
          ? { matcher: entry.matcher.trim() }
          : {}),
        ...(typeof entry.timeout === "number" && Number.isFinite(entry.timeout) && entry.timeout > 0
          ? { timeout: Math.min(entry.timeout, MAX_TIMEOUT_SEC) }
          : {}),
        ...(entry.failClosed === true ? { failClosed: true } : {}),
      });
    }
    if (validEntries.length > 0) {
      cleaned[eventName as HookEventName] = validEntries;
    }
  }

  if (!hooksMapHasEntries(cleaned)) {
    if (existsSync(filePath)) {
      unlinkSync(filePath);
    }
    return { ok: true, filePath };
  }

  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(
    filePath,
    `${JSON.stringify({ version: 1, hooks: cleaned }, null, 2)}\n`,
    "utf8",
  );
  return { ok: true, filePath };
}
