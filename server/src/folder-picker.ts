import { spawn } from "node:child_process";

export function pickWorkspaceFolder(current?: string): Promise<string | null> {
  if (process.platform !== "win32") {
    return Promise.reject(new Error("Klasör seçici şu an yalnızca Windows'ta destekleniyor."));
  }

  const script = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
    "$dialog.Description = 'Çalışma klasörü seç'",
    "$dialog.ShowNewFolderButton = $true",
    "if ($env:MAR_PICK_START -and (Test-Path -LiteralPath $env:MAR_PICK_START)) { $dialog.SelectedPath = $env:MAR_PICK_START }",
    "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.SelectedPath) }",
  ].join("; ");

  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-Command", script], {
      windowsHide: false,
      env: { ...process.env, MAR_PICK_START: current?.trim() ?? "" },
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => reject(error));
    child.on("close", (code) => {
      if (code !== 0 && !stdout.trim()) {
        reject(new Error(stderr.trim() || "Klasör seçici açılamadı."));
        return;
      }
      const path = stdout.trim();
      resolve(path || null);
    });
  });
}
