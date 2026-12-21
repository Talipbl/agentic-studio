import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;
const projectRoot = path.resolve(process.cwd()).replace(/\\/g, "/");
const watchedTopEntries = new Set([
  "src",
  "public",
  "index.html",
  "package.json",
  "vite.config.ts",
  "tsconfig.json",
]);

function isIgnoredByViteWatcher(filePath: string): boolean {
  const normalized = path.resolve(filePath).replace(/\\/g, "/");
  if (normalized === projectRoot) {
    return false;
  }
  if (!normalized.startsWith(`${projectRoot}/`)) {
    return false;
  }
  const rel = normalized.slice(projectRoot.length + 1);
  const top = rel.split("/")[0];
  return !watchedTopEntries.has(top);
}

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. Yalnızca frontend kaynaklarını izle; ajanların çalışma alanına yazdığı dosyalar WebView'ı yenilemesin
      ignored: isIgnoredByViteWatcher,
    },
  },
}));
