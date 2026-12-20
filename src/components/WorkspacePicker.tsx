import { useState } from "react";
import { pickWorkspaceDir } from "../workspace";

type Props = {
  value: string;
  disabled?: boolean;
  compact?: boolean;
  onChange: (dir: string) => void;
};

export function WorkspacePicker({ value, disabled, compact, onChange }: Props) {
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function browse() {
    if (disabled || picking) return;
    setError(null);
    setPicking(true);
    try {
      const selected = await pickWorkspaceDir(value);
      if (selected) onChange(selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Klasör seçilemedi.");
    } finally {
      setPicking(false);
    }
  }

  return (
    <div className={compact ? "workspace-picker compact" : "workspace-picker"}>
      <button
        type="button"
        className="studio-btn workspace-picker-btn"
        title={value || "Çalışma klasörü seç"}
        disabled={disabled || picking}
        onClick={() => void browse()}
      >
        {picking ? "Seçiliyor…" : "📁 Klasör seç"}
      </button>
      <span className="workspace-picker-path" title={value || "Klasör seçilmedi"}>
        {value || "Klasör seçilmedi"}
      </span>
      {error && <span className="small error">{error}</span>}
    </div>
  );
}
