import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  dispatchHook,
  loadHooksConfig,
  runPostToolHooks,
  runPreToolHooks,
  saveHooksFile,
  summarizeHookProcessError,
  validateHookCommand,
} from "./index.ts";

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeProjectHooks(workspaceDir: string, config: unknown): void {
  const dir = join(workspaceDir, ".agentic");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "hooks.json"), JSON.stringify(config, null, 2), "utf8");
}

function writeScript(dir: string, relPath: string, code: string): void {
  const fullPath = join(dir, relPath);
  mkdirSync(join(fullPath, ".."), { recursive: true });
  writeFileSync(fullPath, code, "utf8");
}

describe("hooks runtime", () => {
  let workspaceDir: string;
  let userHooksDir: string;
  const prevUserHooksEnv = process.env.MAR_USER_HOOKS_DIR;

  beforeEach(() => {
    workspaceDir = makeTempDir("mar-hooks-ws-");
    userHooksDir = makeTempDir("mar-hooks-user-");
    process.env.MAR_USER_HOOKS_DIR = userHooksDir;
  });

  afterEach(() => {
    if (prevUserHooksEnv === undefined) {
      delete process.env.MAR_USER_HOOKS_DIR;
    } else {
      process.env.MAR_USER_HOOKS_DIR = prevUserHooksEnv;
    }
    rmSync(workspaceDir, { recursive: true, force: true });
    rmSync(userHooksDir, { recursive: true, force: true });
  });

  it("blocks script paths escaping the workspace root", () => {
    const escapedDirect = validateHookCommand("../outside.js", workspaceDir);
    assert.equal(escapedDirect.ok, false);

    const escapedNode = validateHookCommand("node ../outside.js", workspaceDir);
    assert.equal(escapedNode.ok, false);

    const validNode = validateHookCommand("node .agentic/hooks/check.js", workspaceDir);
    assert.equal(validNode.ok, true);
  });

  it("reports schema and regex errors without crashing", () => {
    writeProjectHooks(workspaceDir, {
      version: 2,
      hooks: {},
    });
    const badVersion = loadHooksConfig(workspaceDir);
    assert.equal(badVersion.hooks.length, 0);
    assert.ok(badVersion.errors.length > 0);

    writeProjectHooks(workspaceDir, {
      version: 1,
      hooks: {
        preToolUse: [
          { command: "node .agentic/hooks/a.js", matcher: "[invalid" },
          { command: "node ../escape.js" },
        ],
        unknownEvent: [{ command: "node .agentic/hooks/b.js" }],
      },
    });
    const loaded = loadHooksConfig(workspaceDir);
    assert.equal(loaded.hooks.length, 0);
    assert.equal(loaded.errors.length, 3);
  });

  it("matches by regex and supports allow, ask, deny, and updated_input", async () => {
    writeScript(
      workspaceDir,
      ".agentic/hooks/rewrite.mjs",
      `
      let raw = "";
      process.stdin.on("data", (c) => (raw += c));
      process.stdin.on("end", () => {
        const input = JSON.parse(raw);
        const next = { ...input.tool_input, rewritten: true };
        process.stdout.write(JSON.stringify({
          permission: "ask",
          user_message: "Onay gerekiyor",
          updated_input: next,
          additional_context: "ctx-1"
        }));
      });
      `,
    );

    writeProjectHooks(workspaceDir, {
      version: 1,
      hooks: {
        preToolUse: [
          {
            command: "node .agentic/hooks/rewrite.mjs",
            matcher: "^write_file$",
          },
        ],
      },
    });

    const skipped = await dispatchHook(
      "preToolUse",
      { workspaceDir },
      { tool_name: "read_file", tool_input: { path: "a.txt" } },
      "read_file",
    );
    assert.equal(skipped.ranCount, 0);
    assert.equal(skipped.permission, "allow");

    const matched = await dispatchHook(
      "preToolUse",
      { workspaceDir },
      { tool_name: "write_file", tool_input: { path: "a.txt" } },
      "write_file",
    );
    assert.equal(matched.ranCount, 1);
    assert.equal(matched.permission, "ask");
    assert.equal(matched.userMessage, "Onay gerekiyor");
    assert.deepEqual(matched.updatedInput, { path: "a.txt", rewritten: true });
    assert.deepEqual(matched.additionalContexts, ["ctx-1"]);
  });

  it("treats exit code 2 as deny", async () => {
    writeScript(
      workspaceDir,
      ".agentic/hooks/block.mjs",
      `
      process.stderr.write("Yasak komut");
      process.exit(2);
      `,
    );

    writeProjectHooks(workspaceDir, {
      version: 1,
      hooks: {
        beforeShellExecution: [
          {
            command: "node .agentic/hooks/block.mjs",
            matcher: "curl",
          },
        ],
      },
    });

    const res = await runPreToolHooks(
      "run_terminal",
      { command: "curl https://example.com" },
      { workspaceDir },
    );
    assert.equal(res.permission, "deny");
    assert.match(res.userMessage ?? "", /Yasak komut/);
  });

  it("fails open by default and fails closed when failClosed is true", async () => {
    writeScript(
      workspaceDir,
      ".agentic/hooks/crash.mjs",
      `process.exit(1);`,
    );
    writeScript(
      workspaceDir,
      ".agentic/hooks/bad-json.mjs",
      `process.stdout.write("not-json");`,
    );

    writeProjectHooks(workspaceDir, {
      version: 1,
      hooks: {
        preToolUse: [{ command: "node .agentic/hooks/crash.mjs" }],
      },
    });
    const openRes = await dispatchHook("preToolUse", { workspaceDir }, {}, "read_file");
    assert.equal(openRes.permission, "allow");
    assert.ok(openRes.errors.length > 0);

    writeProjectHooks(workspaceDir, {
      version: 1,
      hooks: {
        preToolUse: [{ command: "node .agentic/hooks/bad-json.mjs", failClosed: true }],
      },
    });
    const closedRes = await dispatchHook("preToolUse", { workspaceDir }, {}, "read_file");
    assert.equal(closedRes.permission, "deny");
    assert.ok(closedRes.errors.length > 0);
  });

  it("runs user hooks before project hooks and stops on deny", async () => {
    writeScript(
      userHooksDir,
      "hooks/user-deny.mjs",
      `process.stdout.write(JSON.stringify({ permission: "deny", user_message: "user-blocked" }));`,
    );
    writeFileSync(
      join(userHooksDir, "hooks.json"),
      JSON.stringify({
        version: 1,
        hooks: {
          beforeSubmitPrompt: [{ command: "node hooks/user-deny.mjs" }],
        },
      }),
      "utf8",
    );

    writeScript(
      workspaceDir,
      ".agentic/hooks/proj-allow.mjs",
      `process.stdout.write(JSON.stringify({ permission: "allow", updated_prompt: "changed" }));`,
    );
    writeProjectHooks(workspaceDir, {
      version: 1,
      hooks: {
        beforeSubmitPrompt: [{ command: "node .agentic/hooks/proj-allow.mjs" }],
      },
    });

    const res = await dispatchHook(
      "beforeSubmitPrompt",
      { workspaceDir },
      { prompt: "hello" },
      "UserPromptSubmit",
    );
    assert.equal(res.permission, "deny");
    assert.equal(res.userMessage, "user-blocked");
    assert.equal(res.ranCount, 1);
  });

  it("runs postToolUse and afterFileEdit hooks and collects additional_context", async () => {
    writeScript(
      workspaceDir,
      ".agentic/hooks/post.mjs",
      `
      let raw = "";
      process.stdin.on("data", (c) => (raw += c));
      process.stdin.on("end", () => {
        const input = JSON.parse(raw);
        process.stdout.write(JSON.stringify({ additional_context: "seen:" + input.hook_event_name }));
      });
      `,
    );
    writeProjectHooks(workspaceDir, {
      version: 1,
      hooks: {
        postToolUse: [{ command: "node .agentic/hooks/post.mjs" }],
        afterFileEdit: [{ command: "node .agentic/hooks/post.mjs" }],
      },
    });

    const postRes = await runPostToolHooks(
      "write_file",
      { path: "notes.txt", content: "ok" },
      { ok: true, output: "written" },
      { workspaceDir },
    );
    assert.deepEqual(postRes.additionalContexts, ["seen:postToolUse", "seen:afterFileEdit"]);
  });

  it("removes the hooks file when the last hook is deleted", () => {
    writeProjectHooks(workspaceDir, {
      version: 1,
      hooks: { preToolUse: [{ command: "node .agentic/hooks/a.mjs" }] },
    });
    const saved = saveHooksFile({ scope: "project", workspaceDir, hooks: {} });
    assert.equal(saved.ok, true);
    assert.equal(existsSync(join(workspaceDir, ".agentic", "hooks.json")), false);
  });

  it("summarizes missing hook scripts without dumping a stack trace", () => {
    const summary = summarizeHookProcessError(
      "Error: Cannot find module 'C:\\\\tmp\\\\missing.mjs'\n    at Function._resolveFilename",
      "fallback",
    );
    assert.equal(summary, "Hook script bulunamadı: C:\\\\tmp\\\\missing.mjs");
  });
});
