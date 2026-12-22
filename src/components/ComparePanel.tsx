import { useEffect, useMemo, useRef, useState } from "react";
import { runCliCompare, type CliToolStatus } from "../api";
import { WorkspacePicker } from "./WorkspacePicker";
import { StatusBadge, useToast } from "./ui";
import "../styles/compare.css";

type Props = {
  tools: CliToolStatus[];
  workspaceDir: string;
  onWorkspaceChange: (dir: string) => void;
};

type PaneState = {
  status: "idle" | "running" | "done" | "error";
  output: string;
  error?: string;
  durationMs?: number;
};

const EMPTY_PANE: PaneState = { status: "idle", output: "" };

const PROMPT_PRESETS: Array<{ label: string; text: string }> = [
  {
    label: "Mimari Özet",
    text: "Bu projenin klasör yapısını ve temel mimari kararlarını kısa maddeler halinde özetle.",
  },
  {
    label: "Kod İnceleme",
    text: "Son değişikliklerdeki potansiyel hata risklerini, kenar durumları ve iyileştirme önerilerini listele.",
  },
  {
    label: "Test Senaryoları",
    text: "Kritik iş akışları için öncelikli birim ve entegrasyon test senaryolarını öner.",
  },
  {
    label: "Performans Analizi",
    text: "Projede olası performans darboğazlarını tespit et ve somut optimizasyon adımları sun.",
  },
];

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return "—";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} sn`;
}

export function ComparePanel({ tools, workspaceDir, onWorkspaceChange }: Props) {
  const { pushToast } = useToast();
  const [leftId, setLeftId] = useState("");
  const [rightId, setRightId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [running, setRunning] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [panes, setPanes] = useState<Record<string, PaneState>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const readyCount = useMemo(
    () => tools.filter((t) => t.state === "ready").length,
    [tools],
  );

  useEffect(() => {
    if (tools.length === 0) return;
    const ready = tools.filter((t) => t.state === "ready");
    const preferred = ready.length >= 2 ? ready : tools;
    setLeftId((current) => current || preferred[0]?.id || "");
    setRightId((current) => current || preferred[1]?.id || preferred[0]?.id || "");
  }, [tools]);

  async function copyOutput(toolId: string, text: string) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(toolId);
      pushToast({ title: "Çıktı panoya kopyalandı", tone: "success" });
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === toolId ? null : cur));
      }, 1500);
    } catch {
      // yoksay
    }
  }

  function swapTools() {
    if (running) return;
    setLeftId(rightId);
    setRightId(leftId);
  }

  function clearOutputs() {
    if (running) return;
    setPanes({});
    setGlobalError(null);
  }

  async function startCompare(event: React.FormEvent) {
    event.preventDefault();
    const clean = prompt.trim();
    if (!clean || !leftId || !rightId || running) {
      return;
    }
    if (leftId === rightId) {
      setGlobalError("Karşılaştırma için iki farklı araç seçin.");
      return;
    }

    setGlobalError(null);
    setRunning(true);
    setPanes({
      [leftId]: { status: "running", output: "" },
      [rightId]: { status: "running", output: "" },
    });

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await runCliCompare(
        {
          prompt: clean,
          toolIds: [leftId, rightId],
          workspaceDir: workspaceDir.trim() || undefined,
        },
        (ev) => {
          if (ev.type === "tool_delta") {
            setPanes((prev) => ({
              ...prev,
              [ev.toolId]: {
                ...(prev[ev.toolId] ?? EMPTY_PANE),
                status: "running",
                output: (prev[ev.toolId]?.output ?? "") + ev.text,
              },
            }));
          } else if (ev.type === "tool_done") {
            setPanes((prev) => ({
              ...prev,
              [ev.toolId]: {
                status: "done",
                output: ev.output || prev[ev.toolId]?.output || "(Çıktı yok)",
                durationMs: ev.durationMs,
              },
            }));
          } else if (ev.type === "tool_error") {
            setPanes((prev) => ({
              ...prev,
              [ev.toolId]: {
                status: "error",
                output: prev[ev.toolId]?.output ?? "",
                error: ev.message,
                durationMs: ev.durationMs,
              },
            }));
          }
        },
        controller.signal,
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        setGlobalError(error instanceof Error ? error.message : "Karşılaştırma başarısız oldu.");
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  }

  function stopCompare() {
    abortRef.current?.abort();
  }

  const leftPane = panes[leftId] ?? EMPTY_PANE;
  const rightPane = panes[rightId] ?? EMPTY_PANE;
  const hasAnyOutput = Boolean(
    leftPane.output || rightPane.output || leftPane.error || rightPane.error,
  );

  const fasterToolId = useMemo(() => {
    if (
      leftPane.status === "done" &&
      rightPane.status === "done" &&
      leftPane.durationMs &&
      rightPane.durationMs &&
      leftId !== rightId
    ) {
      if (leftPane.durationMs < rightPane.durationMs) return leftId;
      if (rightPane.durationMs < leftPane.durationMs) return rightId;
    }
    return null;
  }, [leftId, rightId, leftPane, rightPane]);

  const labelFor = (tool: CliToolStatus) =>
    `${tool.name} (${
      tool.state === "ready"
        ? "Hazır"
        : tool.state === "auth_required"
          ? "Giriş gerekli"
          : "Kurulu değil"
    })`;

  const toolTone = (tool?: CliToolStatus) =>
    tool?.state === "ready"
      ? "success"
      : tool?.state === "auth_required"
        ? "warning"
        : "neutral";

  const leftTool = tools.find((t) => t.id === leftId);
  const rightTool = tools.find((t) => t.id === rightId);

  const renderPane = (slot: "A" | "B", toolId: string, fallbackTitle: string) => {
    const tool = tools.find((item) => item.id === toolId);
    const state = panes[toolId] ?? EMPTY_PANE;
    const isWinner = fasterToolId === toolId;
    const lineCount = state.output ? state.output.split(/\r?\n/).length : 0;

    const badgeTone =
      state.status === "done"
        ? "success"
        : state.status === "running"
          ? "running"
          : state.status === "error"
            ? "danger"
            : "neutral";

    const badgeText =
      state.status === "idle"
        ? "Bekliyor"
        : state.status === "running"
          ? "Çalışıyor…"
          : state.status === "done"
            ? "Tamamlandı"
            : "Hata";

    return (
      <article className={`cmp-pane ${isWinner ? "is-winner" : ""}`}>
        <div className={`cmp-pane-accent ${slot === "B" ? "cmp-pane-accent--b" : ""}`} />
        <header className="cmp-pane-head">
          <div className="cmp-pane-identity">
            <span className={`cmp-slot-tag ${slot === "A" ? "cmp-slot-tag--a" : "cmp-slot-tag--b"}`}>
              {slot}
            </span>
            <strong className="cmp-pane-title">{tool?.name ?? fallbackTitle}</strong>
            {isWinner && <StatusBadge tone="success">Daha hızlı</StatusBadge>}
          </div>
          <div className="cmp-pane-actions">
            {state.output && (
              <button
                type="button"
                className="ui-btn ui-btn--sm"
                title="Çıktıyı kopyala"
                onClick={() => void copyOutput(toolId, state.output)}
              >
                {copiedId === toolId ? "Kopyalandı ✓" : "Kopyala"}
              </button>
            )}
            <StatusBadge tone={badgeTone}>{badgeText}</StatusBadge>
          </div>
        </header>

        <div className="cmp-pane-body">
          {state.error && <div className="cmp-alert">{state.error}</div>}
          <pre className={`cmp-output ${!state.output ? "is-empty" : ""}`}>
            {state.output ||
              (state.status === "running"
                ? "Yanıt akışı bekleniyor…"
                : "Henüz çıktı yok. Yukarıdan bir görev gönderin.")}
          </pre>
          <footer className="cmp-pane-foot">
            <span>Süre: {formatDuration(state.durationMs)}</span>
            <span>
              {state.output ? `${state.output.length} karakter · ${lineCount} satır` : "—"}
            </span>
          </footer>
        </div>
      </article>
    );
  };

  return (
    <section className="cmp-page">
      <header className="cmp-header">
        <div>
          <div className="cmp-header-title-row">
            <h2>CLI Karşılaştırma Labı</h2>
            <StatusBadge tone={readyCount >= 2 ? "success" : "warning"}>
              {readyCount}/{tools.length} araç hazır
            </StatusBadge>
          </div>
          <p className="cmp-header-sub">
            Aynı görevi iki farklı oturumlu CLI aracına eşzamanlı gönderin; hızı ve çıktı kalitesini yan yana karşılaştırın.
          </p>
        </div>
      </header>

      <form className="ui-card cmp-form-card" onSubmit={startCompare}>
        <div className="cmp-selectors-row">
          <label className="ui-field">
            <span className="cmp-slot-label">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span className="cmp-slot-tag cmp-slot-tag--a">A</span>
                <span>1. Araç</span>
              </span>
              {leftTool && (
                <StatusBadge tone={toolTone(leftTool)}>
                  {leftTool.state === "ready" ? "Hazır" : leftTool.state === "auth_required" ? "Giriş gerekli" : "Yok"}
                </StatusBadge>
              )}
            </span>
            <select value={leftId} onChange={(e) => setLeftId(e.target.value)} disabled={running}>
              {tools.map((tool) => (
                <option key={tool.id} value={tool.id}>
                  {labelFor(tool)}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className="ui-btn cmp-swap-btn"
            title="Araçları yer değiştir"
            aria-label="Araçları yer değiştir"
            disabled={running}
            onClick={swapTools}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="17 1 21 5 17 9" />
              <path d="M3 11V9a4 4 0 0 1 4-4h14" />
              <polyline points="7 23 3 19 7 15" />
              <path d="M21 13v2a4 4 0 0 1-4 4H3" />
            </svg>
          </button>

          <label className="ui-field">
            <span className="cmp-slot-label">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span className="cmp-slot-tag cmp-slot-tag--b">B</span>
                <span>2. Araç</span>
              </span>
              {rightTool && (
                <StatusBadge tone={toolTone(rightTool)}>
                  {rightTool.state === "ready" ? "Hazır" : rightTool.state === "auth_required" ? "Giriş gerekli" : "Yok"}
                </StatusBadge>
              )}
            </span>
            <select value={rightId} onChange={(e) => setRightId(e.target.value)} disabled={running}>
              {tools.map((tool) => (
                <option key={tool.id} value={tool.id}>
                  {labelFor(tool)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="ui-field">
          <span className="ui-field-label">Çalışma Dizini</span>
          <WorkspacePicker
            value={workspaceDir}
            disabled={running}
            onChange={onWorkspaceChange}
          />
        </div>

        <div className="ui-field">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
            <span className="ui-field-label">Karşılaştırma Görevi</span>
            <div className="cmp-presets-row">
              <span className="cmp-presets-label">Hazır şablon:</span>
              {PROMPT_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="cmp-preset-chip"
                  disabled={running}
                  onClick={() => setPrompt(preset.text)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
          <textarea
            className="cmp-prompt-textarea"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !running && prompt.trim()) {
                e.preventDefault();
                void startCompare(e as unknown as React.FormEvent);
              }
            }}
            placeholder="İki CLI aracına eşzamanlı gönderilecek görevi yazın… (Ctrl+Enter ile çalıştır)"
            rows={3}
            disabled={running}
          />
        </div>

        {globalError && <div className="cmp-alert">{globalError}</div>}

        <div className="cmp-form-footer">
          <span className="small muted">
            Kısayol: <code className="mono">Ctrl+Enter</code> · {prompt.trim().length} karakter
          </span>
          <div className="cmp-form-actions">
            {hasAnyOutput && !running && (
              <button type="button" className="ui-btn ui-btn--ghost" onClick={clearOutputs}>
                Sonuçları Temizle
              </button>
            )}
            {running ? (
              <button type="button" className="ui-btn ui-btn--danger" onClick={stopCompare}>
                Durdur
              </button>
            ) : (
              <button
                type="submit"
                className="ui-btn ui-btn--primary"
                disabled={!prompt.trim() || !leftId || !rightId}
              >
                Yan Yana Çalıştır
              </button>
            )}
          </div>
        </div>
      </form>

      <div className="cmp-grid">
        {renderPane("A", leftId, "1. Araç")}
        {renderPane("B", rightId, "2. Araç")}
      </div>
    </section>
  );
}
