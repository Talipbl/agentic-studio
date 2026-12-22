import { useState } from "react";
import { pickWorkspaceDir } from "../../workspace";
import { useToast } from "../ui";

interface WorkspaceChipProps {
  value: string;
  onChange: (dir: string) => void;
}

function shortFolderLabel(dir: string): string {
  if (!dir) return "Klasör seçilmedi";
  const parts = dir.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || dir;
}

export function WorkspaceChip({ value, onChange }: WorkspaceChipProps) {
  const { pushToast } = useToast();
  const [picking, setPicking] = useState(false);

  async function handlePick() {
    if (picking) return;
    setPicking(true);
    try {
      const selected = await pickWorkspaceDir(value);
      if (selected) onChange(selected);
    } catch (err) {
      pushToast({
        title: "Klasör seçilemedi",
        body: err instanceof Error ? err.message : String(err),
        tone: "danger",
      });
    } finally {
      setPicking(false);
    }
  }

  return (
    <button
      type="button"
      className="workspace-chip"
      disabled={picking}
      title={value || "Çalışma klasörü seç"}
      onClick={() => void handlePick()}
    >
      <span aria-hidden="true">📁</span>
      <span className="workspace-chip-text">
        {picking ? "Seçiliyor..." : shortFolderLabel(value)}
      </span>
    </button>
  );
}
