import { pickWorkspaceFolder } from "./api";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function pickWorkspaceDir(current?: string): Promise<string | null> {
  if (isTauriRuntime()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      directory: true,
      multiple: false,
      title: "Çalışma klasörü seç",
      defaultPath: current?.trim() || undefined,
    });
    return typeof selected === "string" && selected.trim() ? selected : null;
  }

  const result = await pickWorkspaceFolder(current);
  return result.path;
}
