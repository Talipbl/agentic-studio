import { useEffect, useRef, useState } from "react";
import type { SecondaryView } from "./AgentGridStudio";

type Props = {
  open: boolean;
  onClose: () => void;
  onLaunchTask: (prompt: string) => void;
  onNavigate: (view: SecondaryView) => void;
};

export function QuickTaskModal({ open, onClose, onLaunchTask, onNavigate }: Props) {
  const [prompt, setPrompt] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setPrompt("");
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) return null;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const clean = prompt.trim();
    if (!clean) return;
    onLaunchTask(clean);
    onClose();
  }

  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        background: "rgba(0, 0, 0, 0.58)",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        paddingTop: "12vh",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(580px, 92vw)",
          borderRadius: 14,
          background: "#131720",
          border: "1px solid #2e3748",
          boxShadow: "0 20px 60px rgba(0,0,0,0.65)",
          padding: 16,
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong style={{ fontSize: 14 }}>Hızlı Görev Penceresi</strong>
          <span className="small muted">Ctrl+K · Esc kapat</span>
        </div>

        <form onSubmit={submit} style={{ display: "flex", gap: 8 }}>
          <input
            ref={inputRef}
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Yeni görev yazın ve Enter ile başlatın..."
            style={{ flex: 1 }}
          />
          <button type="submit" className="studio-btn primary" disabled={!prompt.trim()}>
            Başlat
          </button>
        </form>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(
            [
              [null, "Tuval (Ctrl+1)"],
              ["assistant", "Asistan (Ctrl+2)"],
              ["rag", "RAG (Ctrl+3)"],
              ["workflows", "İş Akışları (Ctrl+4)"],
              ["security", "Güvenlik (Ctrl+5)"],
              ["hooks", "Hook'lar (Ctrl+6)"],
              ["agents", "Ajanlar"],
              ["providers", "Sağlayıcılar"],
            ] as Array<[SecondaryView, string]>
          ).map(([view, label]) => (
            <button
              key={label}
              type="button"
              className="studio-btn"
              style={{ fontSize: 11, padding: "4px 8px" }}
              onClick={() => {
                onNavigate(view);
                onClose();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
