import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import type { ToolName } from "./agents.ts";

export type ToolDefinition = {
  type: "function";
  function: {
    name: ToolName;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ToolExecutionResult = {
  ok: boolean;
  output: string;
};

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", ".data", "target", "gen"]);
const MAX_READ_BYTES = 32_768;
const MAX_SEARCH_FILE_BYTES = 262_144;
const TERMINAL_TIMEOUT_MS = 15_000;
const MAX_TERMINAL_OUTPUT = 16_384;

export function isRiskyTool(name: ToolName): boolean {
  return name === "write_file" || name === "run_terminal";
}

const TOOL_DEFINITIONS: Record<ToolName, ToolDefinition> = {
  read_file: {
    type: "function",
    function: {
      name: "read_file",
      description: "Çalışma klasöründeki bir metin dosyasını okur.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Çalışma klasörüne göre dosya yolu (örn. package.json)." },
          maxBytes: { type: "number", description: "Okunacak en fazla bayt sayısı (varsayılan 32768)." },
        },
        required: ["path"],
      },
    },
  },
  write_file: {
    type: "function",
    function: {
      name: "write_file",
      description: "Çalışma klasöründe bir dosya oluşturur veya üzerine yazar.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Yazılacak dosyanın çalışma klasörüne göre yolu." },
          content: { type: "string", description: "Dosyaya yazılacak UTF-8 metin içeriği." },
        },
        required: ["path", "content"],
      },
    },
  },
  search_dir: {
    type: "function",
    function: {
      name: "search_dir",
      description:
        "Çalışma klasöründe dosya listeler veya dosya adları ile içeriklerinde metin arar.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Arama başlangıç alt klasörü (varsayılan '.')." },
          query: { type: "string", description: "Aranacak metin. Boş bırakılırsa dosyaları listeler." },
          maxResults: { type: "number", description: "En fazla sonuç sayısı (varsayılan 40)." },
        },
      },
    },
  },
  run_terminal: {
    type: "function",
    function: {
      name: "run_terminal",
      description: "Çalışma klasöründe bir terminal/kabuk komutu çalıştırır ve çıktısını döner.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Çalıştırılacak komut." },
          cwd: { type: "string", description: "İsteğe bağlı alt klasör (varsayılan çalışma klasörü)." },
        },
        required: ["command"],
      },
    },
  },
};

export function getToolDefinitions(tools: ToolName[]): ToolDefinition[] {
  return tools.map((name) => TOOL_DEFINITIONS[name]).filter(Boolean);
}

export function resolveSafePath(workspaceDir: string, targetPath: string): string {
  const root = resolve(workspaceDir);
  const resolved = resolve(root, targetPath || ".");
  const rel = relative(root, resolved);
  if (rel.startsWith("..") || rel.includes(`..${sep}`) || resolve(root, rel) !== resolved) {
    throw new Error(`Yol çalışma klasörü dışına çıkamaz: ${targetPath}`);
  }
  return resolved;
}

async function runReadFile(args: Record<string, unknown>, workspaceDir: string): Promise<ToolExecutionResult> {
  const rawPath = typeof args.path === "string" ? args.path.trim() : "";
  if (!rawPath) {
    return { ok: false, output: "path parametresi gereklidir." };
  }
  const fullPath = resolveSafePath(workspaceDir, rawPath);
  const maxBytes =
    typeof args.maxBytes === "number" && args.maxBytes > 0
      ? Math.min(args.maxBytes, 131_072)
      : MAX_READ_BYTES;

  const buffer = await readFile(fullPath);
  const truncated = buffer.byteLength > maxBytes;
  const text = buffer.subarray(0, maxBytes).toString("utf8");
  return {
    ok: true,
    output: truncated ? `${text}\n\n[… dosya ${maxBytes} bayt ile kırpıldı, toplam ${buffer.byteLength} bayt]` : text,
  };
}

async function runWriteFile(args: Record<string, unknown>, workspaceDir: string): Promise<ToolExecutionResult> {
  const rawPath = typeof args.path === "string" ? args.path.trim() : "";
  const content = typeof args.content === "string" ? args.content : null;
  if (!rawPath || content === null) {
    return { ok: false, output: "path ve content parametreleri gereklidir." };
  }
  const fullPath = resolveSafePath(workspaceDir, rawPath);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, "utf8");
  const rel = relative(resolve(workspaceDir), fullPath) || rawPath;
  return {
    ok: true,
    output: `Dosya yazıldı: ${rel} (${Buffer.byteLength(content, "utf8")} bayt)`,
  };
}

async function runSearchDir(args: Record<string, unknown>, workspaceDir: string): Promise<ToolExecutionResult> {
  const subPath = typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
  const maxResults =
    typeof args.maxResults === "number" && args.maxResults > 0 ? Math.min(args.maxResults, 200) : 40;

  const root = resolve(workspaceDir);
  const startDir = resolveSafePath(root, subPath);
  const results: string[] = [];

  async function walk(dir: string): Promise<void> {
    if (results.length >= maxResults) {
      return;
    }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (results.length >= maxResults) {
        return;
      }
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) {
          continue;
        }
        await walk(resolve(dir, entry.name));
        continue;
      }
      const fullPath = resolve(dir, entry.name);
      const relPath = relative(root, fullPath).replace(/\\/g, "/");

      if (!query) {
        results.push(relPath);
        continue;
      }

      if (relPath.toLowerCase().includes(query)) {
        results.push(`[dosya] ${relPath}`);
        if (results.length >= maxResults) {
          return;
        }
      }

      const info = await stat(fullPath).catch(() => null);
      if (!info || info.size > MAX_SEARCH_FILE_BYTES) {
        continue;
      }
      const buf = await readFile(fullPath).catch(() => null);
      if (!buf || buf.includes(0)) {
        continue;
      }
      const lines = buf.toString("utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length && results.length < maxResults; i++) {
        if (lines[i].toLowerCase().includes(query)) {
          results.push(`${relPath}:${i + 1}: ${lines[i].trim().slice(0, 180)}`);
        }
      }
    }
  }

  await walk(startDir);
  if (results.length === 0) {
    return { ok: true, output: query ? `"${query}" için eşleşme bulunamadı.` : "Klasör boş." };
  }
  return { ok: true, output: results.join("\n") };
}

async function runTerminal(args: Record<string, unknown>, workspaceDir: string): Promise<ToolExecutionResult> {
  const command = typeof args.command === "string" ? args.command.trim() : "";
  if (!command) {
    return { ok: false, output: "command parametresi gereklidir." };
  }
  const cwd =
    typeof args.cwd === "string" && args.cwd.trim()
      ? resolveSafePath(workspaceDir, args.cwd.trim())
      : resolve(workspaceDir);

  return new Promise((resolvePromise) => {
    const isWin = process.platform === "win32";
    const child = spawn(
      isWin ? "powershell.exe" : "sh",
      isWin ? ["-NoProfile", "-Command", command] : ["-c", command],
      { cwd, windowsHide: true },
    );

    let output = "";
    let timedOut = false;

    const append = (chunk: Buffer) => {
      if (output.length >= MAX_TERMINAL_OUTPUT) {
        return;
      }
      output += chunk.toString("utf8").slice(0, MAX_TERMINAL_OUTPUT - output.length);
    };

    child.stdout.on("data", append);
    child.stderr.on("data", append);

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, TERMINAL_TIMEOUT_MS);

    child.on("error", (error) => {
      clearTimeout(timer);
      resolvePromise({ ok: false, output: `Komut başlatılamadı: ${error.message}` });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const trimmed = output.trim();
      if (timedOut) {
        resolvePromise({
          ok: false,
          output: `${trimmed}\n[Komut ${TERMINAL_TIMEOUT_MS / 1000} sn zaman aşımına uğradı]`.trim(),
        });
        return;
      }
      resolvePromise({
        ok: code === 0,
        output: trimmed || `(Çıkış kodu: ${code ?? 0}, çıktı yok)`,
      });
    });
  });
}

export async function executeTool(
  name: ToolName,
  args: Record<string, unknown>,
  workspaceDir: string,
): Promise<ToolExecutionResult> {
  try {
    switch (name) {
      case "read_file":
        return await runReadFile(args, workspaceDir);
      case "write_file":
        return await runWriteFile(args, workspaceDir);
      case "search_dir":
        return await runSearchDir(args, workspaceDir);
      case "run_terminal":
        return await runTerminal(args, workspaceDir);
      default:
        return { ok: false, output: `Bilinmeyen araç: ${String(name)}` };
    }
  } catch (error) {
    return {
      ok: false,
      output: error instanceof Error ? error.message : "Araç çalıştırılırken hata oluştu.",
    };
  }
}
