import { useEffect, useMemo, useRef, useState } from "react";
import { COMMAND_ROUTES, type AppRoute } from "./navigation";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (route: AppRoute) => void;
  onLaunchTask: (prompt: string) => void;
}

export function CommandPalette({
  open,
  onClose,
  onNavigate,
  onLaunchTask,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return COMMAND_ROUTES;
    return COMMAND_ROUTES.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        item.keywords.includes(q),
    );
  }, [query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const trimmed = query.trim();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (trimmed && filtered.length === 0) {
      onLaunchTask(trimmed);
      onClose();
      return;
    }
    const chosen = filtered[selectedIndex];
    if (chosen) {
      onNavigate(chosen.route);
      onClose();
    } else if (trimmed) {
      onLaunchTask(trimmed);
      onClose();
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && trimmed) {
      e.preventDefault();
      onLaunchTask(trimmed);
      onClose();
    }
  }

  return (
    <div
      className="cmd-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Komut Paleti"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="cmd-box">
        <form className="cmd-input-row" onSubmit={handleSubmit}>
          <span className="muted" aria-hidden="true">
            ⌘
          </span>
          <input
            ref={inputRef}
            type="text"
            className="cmd-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ekran ara veya Stüdyo görev sohbetine yeni görev yaz..."
          />
          {trimmed && (
            <button
              type="button"
              className="ui-btn ui-btn--primary ui-btn--sm"
              onClick={() => {
                onLaunchTask(trimmed);
                onClose();
              }}
            >
              Sohbete Gönder
            </button>
          )}
        </form>

        <div className="cmd-list" role="listbox">
          {trimmed && (
            <button
              type="button"
              className={`cmd-item ${filtered.length === 0 ? "active" : ""}`}
              onClick={() => {
                onLaunchTask(trimmed);
                onClose();
              }}
            >
              <div>
                <div>Stüdyo Görev Sohbetine Gönder: “{trimmed}”</div>
                <div className="cmd-item-sub">Tuvale geçer ve görev sohbetini açıp doldurur</div>
              </div>
              <span className="cmd-kbd">Ctrl+Enter</span>
            </button>
          )}

          {filtered.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={idx === selectedIndex}
              className={`cmd-item ${idx === selectedIndex ? "active" : ""}`}
              onMouseEnter={() => setSelectedIndex(idx)}
              onClick={() => {
                onNavigate(item.route);
                onClose();
              }}
            >
              <div>
                <div>{item.label}</div>
                <div className="cmd-item-sub">{item.group}</div>
              </div>
              {item.shortcut && <span className="cmd-kbd">{item.shortcut}</span>}
            </button>
          ))}
        </div>

        <div className="cmd-foot">
          <span>↑↓ gezin • Enter seç • Ctrl+Enter görev gönder</span>
          <span>Esc kapat</span>
        </div>
      </div>
    </div>
  );
}
