import {
  copyFileSync,
  cpSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { homedir } from "node:os";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const runtimeDir = join(root, "src-tauri", "resources", "runtime");
const cacheDir = join(root, "src-tauri", "resources", "cache");
const serverSrc = join(root, "server", "src");
const ragSrc = join(root, "rag-service");
const ragVenvPython = join(ragSrc, ".venv", "Scripts", "python.exe");
const ragSitePackages = join(ragSrc, ".venv", "Lib", "site-packages");

const PYTHON_VERSION = "3.12.10";
const PYTHON_EMBED_URL = `https://www.python.org/ftp/python/${PYTHON_VERSION}/python-${PYTHON_VERSION}-embed-amd64.zip`;

const SERVER_DEPENDENCIES = [
  "@hono/node-server",
  "@langchain/core",
  "@langchain/langgraph",
  "@langchain/langgraph-checkpoint",
  "@napi-rs/keyring",
  "@opentelemetry/api",
  "@opentelemetry/exporter-trace-otlp-http",
  "@opentelemetry/resources",
  "@opentelemetry/sdk-trace-base",
  "@opentelemetry/sdk-trace-node",
  "@opentelemetry/semantic-conventions",
  "hono",
  "tsx",
];

function copyFiltered(src, dest, filter) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    if (!filter(from, entry)) continue;
    if (entry.isDirectory()) {
      copyFiltered(from, to, filter);
    } else if (entry.isFile()) {
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to);
    }
  }
}

function shouldCopyServerFile(path, entry) {
  if (entry.isDirectory()) {
    return entry.name !== "node_modules" && entry.name !== "__pycache__";
  }
  return !path.endsWith(".test.ts");
}

function shouldCopyRagFile(path, entry) {
  if (entry.isDirectory()) {
    return entry.name !== ".venv" && entry.name !== "__pycache__";
  }
  return path.endsWith(".py") || path.endsWith(".txt") || path.endsWith(".md");
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} başarısız oldu.`);
  }
}

function runNpmInstall(cwd) {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  run(npmCmd, ["install", "--omit=dev", "--no-fund", "--no-audit"], cwd);
}

function copyNodeBinary(destDir) {
  mkdirSync(destDir, { recursive: true });
  const binaryName = process.platform === "win32" ? "node.exe" : "node";
  copyFileSync(process.execPath, join(destDir, binaryName));
}

function folderSize(dir) {
  let total = 0;
  if (!existsSync(dir)) return 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += folderSize(path);
    else if (entry.isFile()) total += statSync(path).size;
  }
  return total;
}

async function downloadFile(url, dest) {
  if (existsSync(dest) && statSync(dest).size > 0) return;
  mkdirSync(dirname(dest), { recursive: true });
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`İndirilemedi: ${url} (${response.status})`);
  }
  await pipeline(response.body, createWriteStream(dest));
}

function expandZip(zipPath, destDir) {
  rmSync(destDir, { recursive: true, force: true });
  mkdirSync(destDir, { recursive: true });
  if (process.platform === "win32") {
    run("powershell.exe", [
      "-NoProfile",
      "-Command",
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
    ]);
    return;
  }
  run("unzip", ["-o", zipPath, "-d", destDir]);
}

function enableEmbeddedSitePackages(pythonDir) {
  const pth = readdirSync(pythonDir).find((name) => name.endsWith("._pth"));
  if (!pth) {
    throw new Error("Gömülü Python ._pth dosyası bulunamadı.");
  }
  writeFileSync(
    join(pythonDir, pth),
    ["python312.zip", ".", "Lib\\site-packages", "import site", ""].join("\n"),
  );
}

function copyVcRuntimeDlls(pythonDir) {
  const candidates = [
    join(process.env.SystemRoot ?? "C:\\Windows", "System32"),
    dirname(process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs", "Python", "Python312", "python.exe") : ""),
  ];
  for (const dll of ["vcruntime140.dll", "vcruntime140_1.dll"]) {
    const dest = join(pythonDir, dll);
    if (existsSync(dest)) continue;
    for (const dir of candidates) {
      const src = join(dir, dll);
      if (dir && existsSync(src)) {
        copyFileSync(src, dest);
        break;
      }
    }
  }
}

function ensureRagVenv() {
  if (existsSync(ragVenvPython) && existsSync(ragSitePackages)) return;
  console.log("RAG sanal ortamı bulunamadı; rag:setup çalıştırılıyor…");
  run(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "rag:setup"], root);
  if (!existsSync(ragSitePackages)) {
    throw new Error("RAG site-packages oluşturulamadı.");
  }
}

function copyChromaCache(destDir) {
  const sources = [
    join(homedir(), ".cache", "chroma"),
    join(process.env.USERPROFILE ?? homedir(), ".cache", "chroma"),
  ];
  const source = sources.find((path) =>
    existsSync(join(path, "onnx_models", "all-MiniLM-L6-v2", "onnx", "model.onnx")),
  );
  if (!source) {
    console.log("Yerel MiniLM önbelleği yok; ilk RAG çalışmasında model indirilecek.");
    return false;
  }
  cpSync(source, destDir, { recursive: true });
  return true;
}

async function stagePortableRag() {
  ensureRagVenv();
  mkdirSync(cacheDir, { recursive: true });
  const zipPath = join(cacheDir, `python-${PYTHON_VERSION}-embed-amd64.zip`);
  console.log(`Gömülü Python hazırlanıyor (${PYTHON_VERSION})…`);
  await downloadFile(PYTHON_EMBED_URL, zipPath);

  const pythonDir = join(runtimeDir, "python");
  expandZip(zipPath, pythonDir);
  enableEmbeddedSitePackages(pythonDir);
  copyVcRuntimeDlls(pythonDir);

  const sitePackages = join(pythonDir, "Lib", "site-packages");
  mkdirSync(sitePackages, { recursive: true });
  cpSync(ragSitePackages, sitePackages, { recursive: true });

  const pythonExe = join(pythonDir, "python.exe");
  const probe = spawnSync(
    pythonExe,
    ["-c", "import fastapi, uvicorn, chromadb, llama_index, pypdf, docx; print('rag-python-ok')"],
    { encoding: "utf8" },
  );
  if (probe.status !== 0) {
    throw new Error(`Gömülü RAG Python doğrulanamadı: ${probe.stderr || probe.stdout}`);
  }

  const cacheCopied = copyChromaCache(join(runtimeDir, "rag-cache"));
  writeFileSync(
    join(runtimeDir, "rag-runtime.json"),
    `${JSON.stringify(
      {
        python: PYTHON_VERSION,
        cacheBundled: cacheCopied,
        stagedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
}

async function main() {
  const rootPackage = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  rmSync(runtimeDir, { recursive: true, force: true });
  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(join(runtimeDir, ".gitkeep"), "");

  copyFiltered(serverSrc, join(runtimeDir, "server", "src"), shouldCopyServerFile);
  copyFiltered(ragSrc, join(runtimeDir, "rag-service"), shouldCopyRagFile);

  const runtimePackage = {
    name: "agentic-studio-runtime",
    private: true,
    version: rootPackage.version ?? "1.0.0",
    type: "module",
    dependencies: Object.fromEntries(
      SERVER_DEPENDENCIES.map((name) => {
        const range = rootPackage.dependencies?.[name] ?? rootPackage.devDependencies?.[name];
        if (!range) {
          throw new Error(`package.json içinde ${name} bağımlılığı bulunamadı.`);
        }
        return [name, range];
      }),
    ),
  };
  writeFileSync(join(runtimeDir, "package.json"), `${JSON.stringify(runtimePackage, null, 2)}\n`);

  runNpmInstall(runtimeDir);
  copyNodeBinary(join(runtimeDir, "node"));
  await stagePortableRag();

  const tsxCli = join(runtimeDir, "node_modules", "tsx", "dist", "cli.mjs");
  const serverEntry = join(runtimeDir, "server", "src", "index.ts");
  const ragPython = join(runtimeDir, "python", "python.exe");
  if (!existsSync(tsxCli) || !existsSync(serverEntry) || !existsSync(ragPython)) {
    throw new Error("Sahnelenen çalışma zamanı eksik: tsx, server veya RAG Python yok.");
  }

  writeFileSync(
    join(runtimeDir, "manifest.json"),
    `${JSON.stringify(
      {
        version: runtimePackage.version,
        node: process.version,
        python: PYTHON_VERSION,
        stagedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );

  const bytes = folderSize(runtimeDir);
  console.log(
    `Masaüstü çalışma zamanı hazır: ${runtimeDir} (${Math.round(bytes / 1024 / 1024)} MB)`,
  );
}

await main();
