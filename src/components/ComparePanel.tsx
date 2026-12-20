import { useEffect, useRef, useState } from "react";
import { runCliCompare, type CliToolStatus } from "../api";
import { WorkspacePicker } from "./WorkspacePicker";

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

export function ComparePanel({ tools, workspaceDir, onWorkspaceChange }: Props) {
  const [leftId, setLeftId] = useState("");
  const [rightId, setRightId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [running, setRunning] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [panes, setPanes] = useState<Record<string, PaneState>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  async function copyOutput(toolId: string, text: string) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(toolId);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === toolId ? null : cur));
      }, 1500);
    } catch {
      // yoksay
    }
  }

  useEffect(() => {
    if (tools.length === 0) {
      return;
    }
    const ready = tools.filter((t) => t.state === "ready");
    const preferred = ready.length >= 2 ? ready : tools;
    setLeftId((current) => current || preferred[0]?.id || "");
    setRightId((current) => current || preferred[1]?.id || preferred[0]?.id || "");
  }, [tools]);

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

  const labelFor = (tool: CliToolStatus) =>
    `${tool.name} (${tool.state === "ready" ? "Hazır" : tool.state === "auth_required" ? "Giriş gerekli" : "Yok"})`;

  const renderPane = (toolId: string, fallbackTitle: string) => {
    const tool = tools.find((item) => item.id === toolId);
    const state = panes[toolId] ?? EMPTY_PANE;
    return (
      <article className="compare-card">
        <header className="compare-card-head">
          <strong>{tool?.name ?? fallbackTitle}</strong>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {state.output && (
              <button
                type="button"
                className="copy-mini-btn"
                title="Çıktıyı kopyala"
                onClick={() => void copyOutput(toolId, state.output)}
              >
                {copiedId === toolId ? "Kopyalandı ✓" : "Kopyala"}
              </button>
            )}
            <span className={`status-pill ${state.status === "done" ? "ready" : state.status === "error" ? "auth_required" : "missing"}`}>
              {state.status === "idle"
                ? "Bekliyor"
                : state.status === "running"
                  ? "Çalışıyor…"
                  : state.status === "done"
                    ? `Tamamlandı${state.durationMs ? ` · ${(state.durationMs / 1000).toFixed(1)}s` : ""}`
                    : "Hata"}
            </span>
          </div>
        </header>
        {state.error && <p className="error small">{state.error}</p>}
        <pre className="compare-output">{state.output || (state.status === "running" ? "…" : "Henüz çıktı yok.")}</pre>
      </article>
    );
  };

  return (
    <section className="panel panel-wide">
      <div>
        <h2>Yan yana araç karşılaştırma</h2>
        <p className="muted small">
          Aynı görevi iki farklı oturumlu araca aynı anda gönderip sonuçları yan yana karşılaştırın.
        </p>
      </div>

      <form className="provider-form" onSubmit={startCompare}>
        <div className="compare-controls">
          <label>
            Araç 1
            <select value={leftId} onChange={(e) => setLeftId(e.target.value)} disabled={running}>
              {tools.map((tool) => (
                <option key={tool.id} value={tool.id}>
                  {labelFor(tool)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Araç 2
            <select value={rightId} onChange={(e) => setRightId(e.target.value)} disabled={running}>
              {tools.map((tool) => (
                <option key={tool.id} value={tool.id}>
                  {labelFor(tool)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label>
          Çalışma klasörü
          <WorkspacePicker
            value={workspaceDir}
            disabled={running}
            onChange={onWorkspaceChange}
          />
        </label>

        <label>
          Görev
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !running && prompt.trim()) {
                e.preventDefault();
                void startCompare(e as unknown as React.FormEvent);
              }
            }}
            placeholder="İki araca birden gönderilecek görevi yazın… (Ctrl+Enter ile çalıştır)"
            rows={3}
            disabled={running}
          />
        </label>

        {globalError && <p className="error">{globalError}</p>}

        <div className="row-actions">
          {running ? (
            <button type="button" className="ghost" onClick={stopCompare}>
              Durdur
            </button>
          ) : (
            <button type="submit" className="primary" disabled={!prompt.trim() || !leftId || !rightId}>
              Yan yana çalıştır
            </button>
          )}
        </div>
      </form>

      <div className="compare-grid">
        {renderPane(leftId, "Araç 1")}
        {renderPane(rightId, "Araç 2")}
      </div>
    </section>
  );
}
