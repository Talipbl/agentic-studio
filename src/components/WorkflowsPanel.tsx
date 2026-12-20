import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelWorkflowRun,
  createWorkflow,
  deleteWorkflow,
  fetchWorkflowRun,
  fetchWorkflowRuns,
  fetchWorkflows,
  runWorkflow,
  updateWorkflow,
  type Agent,
  type CliToolStatus,
  type ModelChoice,
  type StepTargetType,
  type Workflow,
  type WorkflowMode,
  type WorkflowRunDetail,
  type WorkflowRunStatus,
  type WorkflowRunStepView,
  type WorkflowRunSummary,
  type WorkflowStep,
  type WorkflowStepRunStatus,
} from "../api";
import { WorkspacePicker } from "./WorkspacePicker";

type ChoiceOption = ModelChoice & { key: string; label: string };

type Props = {
  agents: Agent[];
  cliTools: CliToolStatus[];
  modelOptions: ChoiceOption[];
  defaultModelKey: string;
  workspaceDir: string;
  onWorkspaceChange: (dir: string) => void;
};

type LiveStep = {
  stepIndex: number;
  stepName: string;
  targetType: string;
  targetLabel: string;
  status: WorkflowStepRunStatus;
  output: string;
  error?: string | null;
};

const RUN_STATUS_LABEL: Record<WorkflowRunStatus, string> = {
  running: "Çalışıyor…",
  completed: "Tamamlandı",
  failed: "Hata",
  cancelled: "İptal edildi",
};

const STEP_STATUS_LABEL: Record<WorkflowStepRunStatus, string> = {
  pending: "Bekliyor",
  running: "Çalışıyor…",
  completed: "Tamamlandı",
  failed: "Hata",
  cancelled: "İptal edildi",
};

function makeEmptyStep(index: number, agents: Agent[]): WorkflowStep {
  return {
    id: `step-${Date.now()}-${index}`,
    name: `Adım ${index + 1}`,
    instruction: "",
    targetType: "agent",
    agentId: agents[0]?.id ?? null,
    providerId: null,
    model: null,
    cliToolId: null,
    systemPrompt: "",
  };
}

export function WorkflowsPanel({
  agents,
  cliTools,
  modelOptions,
  defaultModelKey,
  workspaceDir,
  onWorkspaceChange,
}: Props) {
  const [tab, setTab] = useState<"run" | "editor">("run");
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [runs, setRuns] = useState<WorkflowRunSummary[]>([]);
  const [inspectedRun, setInspectedRun] = useState<WorkflowRunDetail | null>(null);

  // Çalıştırma durumu
  const [taskInput, setTaskInput] = useState("");
  const [fallbackModelKey, setFallbackModelKey] = useState(defaultModelKey);
  const [running, setRunning] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<WorkflowRunStatus | null>(null);
  const [liveSteps, setLiveSteps] = useState<LiveStep[]>([]);
  const [runError, setRunError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Görsel editör durumu
  const [editingId, setEditingId] = useState<string | null>(null);
  const [wfName, setWfName] = useState("");
  const [wfDesc, setWfDesc] = useState("");
  const [wfMode, setWfMode] = useState<WorkflowMode>("sequential");
  const [wfSteps, setWfSteps] = useState<WorkflowStep[]>([]);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    const [wfRes, runRes] = await Promise.all([fetchWorkflows(), fetchWorkflowRuns()]);
    setWorkflows(wfRes.workflows);
    setRuns(runRes.runs);
    setSelectedWorkflowId((current) =>
      wfRes.workflows.some((w) => w.id === current) ? current : (wfRes.workflows[0]?.id ?? ""),
    );
  }, []);

  useEffect(() => {
    void loadAll().catch(() => undefined);
  }, [loadAll]);

  useEffect(() => {
    if (!fallbackModelKey && defaultModelKey) {
      setFallbackModelKey(defaultModelKey);
    }
  }, [defaultModelKey, fallbackModelKey]);

  const selectedWorkflow = workflows.find((w) => w.id === selectedWorkflowId) ?? null;

  function startNewWorkflow() {
    setEditingId(null);
    setWfName("");
    setWfDesc("");
    setWfMode("sequential");
    setWfSteps([
      { ...makeEmptyStep(0, agents), name: "Planla", instruction: "Görevi adımlara böl." },
      { ...makeEmptyStep(1, agents), name: "Uygula", instruction: "Planı temel alarak çözümü üret." },
    ]);
    setEditorError(null);
    setTab("editor");
  }

  function startEditWorkflow(wf: Workflow) {
    setEditingId(wf.id);
    setWfName(wf.name);
    setWfDesc(wf.description);
    setWfMode(wf.mode);
    setWfSteps(wf.steps.map((s) => ({ ...s })));
    setEditorError(null);
    setTab("editor");
  }

  function updateStep(index: number, patch: Partial<WorkflowStep>) {
    setWfSteps((current) =>
      current.map((step, idx) => (idx === index ? { ...step, ...patch } : step)),
    );
  }

  function changeStepTargetType(index: number, targetType: StepTargetType) {
    const firstModel = modelOptions[0] ?? null;
    const firstCli = cliTools.find((t) => t.state === "ready") ?? cliTools[0] ?? null;
    updateStep(index, {
      targetType,
      agentId: targetType === "agent" ? (agents[0]?.id ?? null) : null,
      providerId: targetType === "model" ? (firstModel?.providerId ?? null) : null,
      model: targetType === "model" ? (firstModel?.model ?? null) : null,
      cliToolId: targetType === "cli" ? (firstCli?.id ?? null) : null,
    });
  }

  function moveStep(index: number, delta: -1 | 1) {
    const next = index + delta;
    if (next < 0 || next >= wfSteps.length) {
      return;
    }
    setWfSteps((current) => {
      const copy = [...current];
      const [item] = copy.splice(index, 1);
      copy.splice(next, 0, item);
      return copy;
    });
  }

  function removeStep(index: number) {
    setWfSteps((current) => current.filter((_, idx) => idx !== index));
  }

  async function saveWorkflow(event: React.FormEvent) {
    event.preventDefault();
    setEditorError(null);
    setSaving(true);
    try {
      const payload = {
        name: wfName.trim(),
        description: wfDesc.trim(),
        mode: wfMode,
        steps: wfSteps,
      };
      const res = editingId
        ? await updateWorkflow(editingId, payload)
        : await createWorkflow(payload);
      await loadAll();
      setSelectedWorkflowId(res.workflow.id);
      setTab("run");
    } catch (error) {
      setEditorError(error instanceof Error ? error.message : "İş akışı kaydedilemedi.");
    } finally {
      setSaving(false);
    }
  }

  async function removeWorkflow(id: string) {
    setRunError(null);
    try {
      await deleteWorkflow(id);
      await loadAll();
    } catch (error) {
      setRunError(error instanceof Error ? error.message : "İş akışı silinemedi.");
    }
  }

  async function handleStartRun(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedWorkflow || !taskInput.trim() || running) {
      return;
    }

    setRunError(null);
    setInspectedRun(null);
    setRunning(true);
    setActiveRunId(null);
    setLiveStatus("running");
    setLiveSteps([]);

    const fallback = modelOptions.find((opt) => opt.key === fallbackModelKey) ?? null;
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await runWorkflow(
        selectedWorkflow.id,
        {
          input: taskInput.trim(),
          workspaceDir: workspaceDir.trim() || undefined,
          fallbackProviderId: fallback?.providerId ?? null,
          fallbackModel: fallback?.model ?? null,
        },
        (ev) => {
          if (ev.type === "run_start") {
            setActiveRunId(ev.runId);
            setLiveSteps(
              ev.steps.map((s) => ({
                stepIndex: s.stepIndex,
                stepName: s.stepName,
                targetType: s.targetType,
                targetLabel: s.targetLabel,
                status: "pending",
                output: "",
              })),
            );
          } else if (ev.type === "step_start") {
            setLiveSteps((prev) =>
              prev.map((step) =>
                step.stepIndex === ev.stepIndex ? { ...step, status: "running" } : step,
              ),
            );
          } else if (ev.type === "step_delta") {
            setLiveSteps((prev) =>
              prev.map((step) =>
                step.stepIndex === ev.stepIndex
                  ? { ...step, output: step.output + ev.text }
                  : step,
              ),
            );
          } else if (ev.type === "step_done") {
            setLiveSteps((prev) =>
              prev.map((step) =>
                step.stepIndex === ev.stepIndex
                  ? { ...step, status: "completed", output: ev.output }
                  : step,
              ),
            );
          } else if (ev.type === "step_error") {
            setLiveSteps((prev) =>
              prev.map((step) =>
                step.stepIndex === ev.stepIndex
                  ? { ...step, status: "failed", error: ev.message }
                  : step,
              ),
            );
          } else if (ev.type === "run_done") {
            setLiveStatus(ev.status);
            if (ev.error) {
              setRunError(ev.error);
            }
          }
        },
        controller.signal,
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        setRunError(error instanceof Error ? error.message : "Akış çalıştırılamadı.");
        setLiveStatus("failed");
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
      await loadAll().catch(() => undefined);
    }
  }

  async function handleCancelRun() {
    if (activeRunId) {
      await cancelWorkflowRun(activeRunId).catch(() => undefined);
    }
    abortRef.current?.abort();
    setLiveStatus("cancelled");
    setRunning(false);
    await loadAll().catch(() => undefined);
  }

  async function openHistoryRun(runId: string) {
    try {
      const detail = await fetchWorkflowRun(runId);
      setInspectedRun(detail);
    } catch (error) {
      setRunError(error instanceof Error ? error.message : "Akış detayı yüklenemedi.");
    }
  }

  const targetSummary = (step: WorkflowStep) => {
    if (step.targetType === "cli") {
      const tool = cliTools.find((t) => t.id === step.cliToolId);
      return `Oturumlu: ${tool?.name ?? step.cliToolId ?? "?"}`;
    }
    if (step.targetType === "agent") {
      const agent = agents.find((a) => a.id === step.agentId);
      return `Ajan: ${agent?.name ?? step.agentId ?? "?"}`;
    }
    return `Model: ${step.model ?? "?"}`;
  };

  const statusPillClass = (status: WorkflowRunStatus | WorkflowStepRunStatus) => {
    if (status === "completed") return "ready";
    if (status === "failed" || status === "cancelled") return "auth_required";
    return "missing";
  };

  const displayedSteps: Array<{
    stepIndex: number;
    stepName: string;
    targetLabel: string;
    status: WorkflowStepRunStatus;
    output: string;
    error?: string | null;
  }> = inspectedRun
    ? inspectedRun.steps.map((s: WorkflowRunStepView) => ({
        stepIndex: s.stepIndex,
        stepName: s.stepName,
        targetLabel: s.targetLabel,
        status: s.status,
        output: s.output,
        error: s.error,
      }))
    : liveSteps;

  return (
    <section className="panel panel-wide">
      <div className="panel-head">
        <div>
          <h2>İş akışları ve takım</h2>
          <p className="muted small">
            Sıralı akış veya takım kipi oluşturun; her adıma ajan, model veya oturumlu araç atayın.
          </p>
        </div>
        <div className="row-actions">
          <button
            type="button"
            className={tab === "run" ? "primary" : "ghost"}
            onClick={() => setTab("run")}
          >
            Çalıştır & Geçmiş
          </button>
          <button
            type="button"
            className={tab === "editor" ? "primary" : "ghost"}
            onClick={startNewWorkflow}
          >
            + Yeni akış
          </button>
        </div>
      </div>

      {tab === "editor" ? (
        <form className="provider-form" onSubmit={saveWorkflow}>
          <h3>{editingId ? "İş akışını düzenle" : "Görsel akış editörü"}</h3>

          <div className="compare-controls">
            <label>
              Akış adı
              <input
                value={wfName}
                onChange={(e) => setWfName(e.target.value)}
                placeholder="Örn. Codex + Yerel Model İnceleme"
                required
              />
            </label>
            <label>
              Kip
              <select value={wfMode} onChange={(e) => setWfMode(e.target.value as WorkflowMode)}>
                <option value="sequential">Sıralı akış (Adım 1 → 2 → 3)</option>
                <option value="team">Takım kipi (Yönetici + Uzmanlar)</option>
              </select>
            </label>
          </div>

          <label>
            Açıklama
            <input
              value={wfDesc}
              onChange={(e) => setWfDesc(e.target.value)}
              placeholder="Bu akış ne yapar?"
            />
          </label>

          {wfMode === "team" && (
            <p className="small muted">
              Takım kipinde <strong>1. adım Yönetici</strong> (görevi böler ve sonuçları birleştirir),
              sonraki adımlar ise <strong>Uzmanlar</strong> olarak paralel çalışır (en az 2 uzman).
            </p>
          )}

          <div className="flow-editor">
            {wfSteps.map((step, index) => {
              const stepModelKey =
                step.providerId && step.model ? `${step.providerId}|${step.model}` : "";
              return (
                <div key={step.id} className="flow-node-wrap">
                  {index > 0 && <div className="flow-arrow">↓</div>}
                  <div className="flow-node">
                    <div className="flow-node-head">
                      <strong>
                        {wfMode === "team"
                          ? index === 0
                            ? "1. Yönetici"
                            : `${index + 1}. Uzman`
                          : `Adım ${index + 1}`}
                      </strong>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="ghost small-btn"
                          disabled={index === 0}
                          onClick={() => moveStep(index, -1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="ghost small-btn"
                          disabled={index === wfSteps.length - 1}
                          onClick={() => moveStep(index, 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="ghost small-btn"
                          disabled={wfSteps.length <= 1}
                          onClick={() => removeStep(index)}
                        >
                          Sil
                        </button>
                      </div>
                    </div>

                    <div className="compare-controls">
                      <label>
                        Adım adı
                        <input
                          value={step.name}
                          onChange={(e) => updateStep(index, { name: e.target.value })}
                          required
                        />
                      </label>
                      <label>
                        Hedef türü
                        <select
                          value={step.targetType}
                          onChange={(e) =>
                            changeStepTargetType(index, e.target.value as StepTargetType)
                          }
                        >
                          <option value="agent">Ajan</option>
                          <option value="model">Model</option>
                          <option value="cli">Oturumlu araç (CLI)</option>
                        </select>
                      </label>
                    </div>

                    {step.targetType === "agent" && (
                      <div className="compare-controls">
                        <label>
                          Ajan
                          <select
                            value={step.agentId ?? ""}
                            onChange={(e) => updateStep(index, { agentId: e.target.value || null })}
                          >
                            <option value="">Ajan seçin</option>
                            {agents.map((agent) => (
                              <option key={agent.id} value={agent.id}>
                                {agent.name} · {agent.role}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Model geçersiz kılma (isteğe bağlı)
                          <select
                            value={stepModelKey}
                            onChange={(e) => {
                              const opt = modelOptions.find((o) => o.key === e.target.value);
                              updateStep(index, {
                                providerId: opt?.providerId ?? null,
                                model: opt?.model ?? null,
                              });
                            }}
                          >
                            <option value="">Ajanın / akışın varsayılan modeli</option>
                            {modelOptions.map((opt) => (
                              <option key={opt.key} value={opt.key}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )}

                    {step.targetType === "model" && (
                      <label>
                        Model
                        <select
                          value={stepModelKey}
                          onChange={(e) => {
                            const opt = modelOptions.find((o) => o.key === e.target.value);
                            updateStep(index, {
                              providerId: opt?.providerId ?? null,
                              model: opt?.model ?? null,
                            });
                          }}
                        >
                          <option value="">Model seçin</option>
                          {modelOptions.map((opt) => (
                            <option key={opt.key} value={opt.key}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    {step.targetType === "cli" && (
                      <label>
                        Oturumlu araç
                        <select
                          value={step.cliToolId ?? ""}
                          onChange={(e) =>
                            updateStep(index, { cliToolId: e.target.value || null })
                          }
                        >
                          <option value="">Araç seçin</option>
                          {cliTools.map((tool) => (
                            <option key={tool.id} value={tool.id}>
                              {tool.name} ({tool.state === "ready" ? "Hazır" : tool.state === "auth_required" ? "Giriş gerekli" : "Yok"})
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    <label>
                      Adım talimatı
                      <textarea
                        value={step.instruction}
                        onChange={(e) => updateStep(index, { instruction: e.target.value })}
                        placeholder="Bu adım önceki çıktıyla ne yapmalı?"
                        rows={2}
                      />
                    </label>
                  </div>
                </div>
              );
            })}
          </div>

          {editorError && <p className="error">{editorError}</p>}

          <div className="row-actions">
            <button
              type="button"
              className="ghost"
              onClick={() => setWfSteps((cur) => [...cur, makeEmptyStep(cur.length, agents)])}
            >
              + Adım ekle
            </button>
            <button type="submit" className="primary" disabled={saving || !wfName.trim()}>
              {saving ? "Kaydediliyor…" : editingId ? "Güncelle" : "Akışı kaydet"}
            </button>
            <button type="button" className="ghost" onClick={() => setTab("run")}>
              Vazgeç
            </button>
          </div>
        </form>
      ) : (
        <>
          <form className="provider-form" onSubmit={handleStartRun}>
            <div className="workflow-select-row">
              <label>
                İş akışı
                <select
                  value={selectedWorkflowId}
                  onChange={(e) => setSelectedWorkflowId(e.target.value)}
                  disabled={running}
                >
                  {workflows.map((wf) => (
                    <option key={wf.id} value={wf.id}>
                      {wf.name} ({wf.mode === "team" ? "Takım" : "Sıralı"})
                    </option>
                  ))}
                </select>
              </label>
              {selectedWorkflow && (
                <div className="row-actions">
                  <button
                    type="button"
                    className="ghost"
                    disabled={running}
                    onClick={() => startEditWorkflow(selectedWorkflow)}
                  >
                    Düzenle
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    disabled={running}
                    onClick={() => void removeWorkflow(selectedWorkflow.id)}
                  >
                    Sil
                  </button>
                </div>
              )}
            </div>

            {selectedWorkflow && (
              <div className="flow-preview">
                {selectedWorkflow.steps.map((step, idx) => (
                  <span key={step.id} className="flow-chip-wrap">
                    {idx > 0 && <span className="muted">→</span>}
                    <span className="flow-chip">
                      <strong>{step.name}</strong>
                      <small className="muted"> · {targetSummary(step)}</small>
                    </span>
                  </span>
                ))}
              </div>
            )}

            <div className="compare-controls">
              <label>
                Varsayılan model (ajan adımları için)
                <select
                  value={fallbackModelKey}
                  onChange={(e) => setFallbackModelKey(e.target.value)}
                  disabled={running}
                >
                  <option value="">Model seçilmedi</option>
                  {modelOptions.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Çalışma klasörü
                <WorkspacePicker
                  value={workspaceDir}
                  disabled={running}
                  onChange={onWorkspaceChange}
                />
              </label>
            </div>

            <label>
              Görev
              <textarea
                value={taskInput}
                onChange={(e) => setTaskInput(e.target.value)}
                placeholder="İş akışına verilecek görevi yazın…"
                rows={3}
                disabled={running}
              />
            </label>

            {runError && <p className="error">{runError}</p>}

            <div className="row-actions">
              {running ? (
                <button type="button" className="ghost" onClick={() => void handleCancelRun()}>
                  İptal et
                </button>
              ) : (
                <button
                  type="submit"
                  className="primary"
                  disabled={!selectedWorkflow || !taskInput.trim()}
                >
                  Akışı başlat
                </button>
              )}
              {liveStatus && !inspectedRun && (
                <span className={`status-pill ${statusPillClass(liveStatus)}`}>
                  {RUN_STATUS_LABEL[liveStatus]}
                </span>
              )}
            </div>
          </form>

          {displayedSteps.length > 0 && (
            <div className="run-steps-section">
              <div className="panel-head">
                <h3>
                  {inspectedRun
                    ? `Geçmiş kayıt: ${inspectedRun.run.workflowName}`
                    : "Adım çıktıları"}
                </h3>
                {inspectedRun && (
                  <span className={`status-pill ${statusPillClass(inspectedRun.run.status)}`}>
                    {RUN_STATUS_LABEL[inspectedRun.run.status]}
                  </span>
                )}
              </div>

              <div className="run-steps-list">
                {displayedSteps.map((step) => (
                  <article key={step.stepIndex} className="compare-card">
                    <header className="compare-card-head">
                      <div>
                        <strong>
                          {step.stepIndex + 1}. {step.stepName}
                        </strong>
                        <span className="muted small"> · {step.targetLabel}</span>
                      </div>
                      <span className={`status-pill ${statusPillClass(step.status)}`}>
                        {STEP_STATUS_LABEL[step.status]}
                      </span>
                    </header>
                    {step.error && <p className="error small">{step.error}</p>}
                    <pre className="step-output">
                      {step.output || (step.status === "running" ? "…" : "Henüz çıktı yok.")}
                    </pre>
                  </article>
                ))}
              </div>
            </div>
          )}

          <div className="run-history">
            <h3>Akış geçmişi</h3>
            {runs.length === 0 ? (
              <p className="muted small">Henüz çalıştırılmış iş akışı yok.</p>
            ) : (
              <ul className="provider-list">
                {runs.map((run) => (
                  <li key={run.id}>
                    <div>
                      <div className="cli-tool-title">
                        <strong>{run.workflowName}</strong>
                        <span className={`status-pill ${statusPillClass(run.status)}`}>
                          {RUN_STATUS_LABEL[run.status]}
                        </span>
                        <span className="badge-muted">
                          {run.mode === "team" ? "Takım" : "Sıralı"}
                        </span>
                      </div>
                      <div className="small muted">{run.input.slice(0, 120)}</div>
                      <div className="small muted">{run.startedAt}</div>
                    </div>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => void openHistoryRun(run.id)}
                    >
                      İncele
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
