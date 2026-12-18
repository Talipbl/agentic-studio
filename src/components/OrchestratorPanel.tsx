import { useCallback, useEffect, useRef, useState } from "react";
import {
  executePlan,
  fetchCapabilities,
  fetchPresets,
  planTask,
  rateEvaluation,
  updateCapability,
  type Agent,
  type CapabilityProfile,
  type CliToolStatus,
  type ModelChoice,
  type OrchestratorPlan,
  type OrchestratorPreset,
  type PlannedStep,
  type StepTargetType,
  type TaskDomain,
  type TaskEvaluation,
} from "../api";

type ChoiceOption = ModelChoice & { key: string; label: string };

type Props = {
  agents: Agent[];
  cliTools: CliToolStatus[];
  modelOptions: ChoiceOption[];
  workspaceDir: string;
  onWorkspaceChange: (dir: string) => void;
};

type LiveStepState = {
  step: PlannedStep;
  status: "pending" | "running" | "done" | "error";
  output: string;
  error?: string;
  latencyMs?: number;
  evaluation?: TaskEvaluation;
  rating?: 1 | -1;
};

export function OrchestratorPanel({
  agents,
  cliTools,
  modelOptions,
  workspaceDir,
  onWorkspaceChange,
}: Props) {
  const [tab, setTab] = useState<"session" | "memory">("session");
  const [presets, setPresets] = useState<OrchestratorPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState("builtin-preset-auto");
  const [profiles, setProfiles] = useState<CapabilityProfile[]>([]);
  const [domainLabels, setDomainLabels] = useState<Record<TaskDomain, string>>({
    coding: "Kodlama",
    debugging: "Hata ayıklama",
    architecture: "Mimari ve tasarım",
    research: "Araştırma ve analiz",
    writing: "Yazı ve özetleme",
    general: "Genel",
  });

  const [task, setTask] = useState("");
  const [planning, setPlanning] = useState(false);
  const [running, setRunning] = useState(false);
  const [plan, setPlan] = useState<OrchestratorPlan | null>(null);
  const [liveSteps, setLiveSteps] = useState<LiveStepState[]>([]);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Profil notu düzenleme
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [scoreDraft, setScoreDraft] = useState("0.75");

  const loadData = useCallback(async () => {
    const [capRes, presetRes] = await Promise.all([fetchCapabilities(), fetchPresets()]);
    setProfiles(capRes.profiles);
    setDomainLabels(capRes.domainLabels);
    setPresets(presetRes.presets);
  }, []);

  useEffect(() => {
    void loadData().catch(() => undefined);
  }, [loadData]);

  async function handlePlanOnly() {
    if (!task.trim() || planning || running) return;
    setError(null);
    setPlanning(true);
    setLiveSteps([]);
    try {
      const res = await planTask({
        task: task.trim(),
        workspaceDir: workspaceDir.trim() || undefined,
        presetId: selectedPresetId || null,
      });
      setPlan(res.plan);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Plan oluşturulamadı.");
    } finally {
      setPlanning(false);
    }
  }

  function updatePlannedStep(index: number, patch: Partial<PlannedStep>) {
    setPlan((current) => {
      if (!current) return null;
      return {
        ...current,
        decidedBy: "user_override",
        steps: current.steps.map((step, idx) => (idx === index ? { ...step, ...patch } : step)),
      };
    });
  }

  function changePlannedTargetType(index: number, targetType: StepTargetType) {
    const readyCli = cliTools.find((t) => t.state === "ready") ?? cliTools[0];
    const firstModel = modelOptions[0];
    const firstAgent = agents[0];
    if (targetType === "cli" && readyCli) {
      updatePlannedStep(index, {
        targetType: "cli",
        targetId: readyCli.id,
        providerId: null,
        model: readyCli.models?.[0] ?? null,
        targetLabel: readyCli.name,
      });
    } else if (targetType === "agent" && firstAgent) {
      updatePlannedStep(index, {
        targetType: "agent",
        targetId: firstAgent.id,
        providerId: firstAgent.providerId ?? firstModel?.providerId ?? null,
        model: firstAgent.model ?? firstModel?.model ?? null,
        targetLabel: `${firstAgent.name} · ${firstAgent.model ?? firstModel?.model ?? ""}`,
      });
    } else if (targetType === "model" && firstModel) {
      updatePlannedStep(index, {
        targetType: "model",
        targetId: firstModel.providerId,
        providerId: firstModel.providerId,
        model: firstModel.model,
        targetLabel: firstModel.label,
      });
    }
  }

  async function runExecution(explicitPlan?: OrchestratorPlan) {
    if ((!explicitPlan && !task.trim()) || running) return;
    setError(null);
    setRunning(true);
    setLiveSteps([]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await executePlan(
        explicitPlan
          ? { plan: explicitPlan, workspaceDir: workspaceDir.trim() || undefined }
          : {
              task: task.trim(),
              workspaceDir: workspaceDir.trim() || undefined,
              presetId: selectedPresetId || null,
            },
        (ev) => {
          if (ev.type === "plan_ready") {
            setPlan(ev.plan);
            setLiveSteps(
              ev.plan.steps.map((step) => ({
                step,
                status: "pending",
                output: "",
              })),
            );
          } else if (ev.type === "step_start") {
            setLiveSteps((prev) =>
              prev.map((item, idx) =>
                idx === ev.stepIndex ? { ...item, status: "running" } : item,
              ),
            );
          } else if (ev.type === "step_delta") {
            setLiveSteps((prev) =>
              prev.map((item, idx) =>
                idx === ev.stepIndex ? { ...item, output: item.output + ev.text } : item,
              ),
            );
          } else if (ev.type === "step_done") {
            setLiveSteps((prev) =>
              prev.map((item, idx) =>
                idx === ev.stepIndex
                  ? { ...item, status: "done", output: ev.output, latencyMs: ev.latencyMs }
                  : item,
              ),
            );
          } else if (ev.type === "step_error") {
            setLiveSteps((prev) =>
              prev.map((item, idx) =>
                idx === ev.stepIndex
                  ? { ...item, status: "error", error: ev.message, latencyMs: ev.latencyMs }
                  : item,
              ),
            );
          } else if (ev.type === "evaluation_recorded") {
            setLiveSteps((prev) =>
              prev.map((item, idx) =>
                idx === ev.stepIndex ? { ...item, evaluation: ev.evaluation } : item,
              ),
            );
            void loadData().catch(() => undefined);
          }
        },
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "Yönetici yürütmesi başarısız oldu.");
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
      await loadData().catch(() => undefined);
    }
  }

  async function handleRate(stepIndex: number, evalId: string, rating: 1 | -1) {
    try {
      await rateEvaluation(evalId, rating);
      setLiveSteps((prev) =>
        prev.map((item, idx) => (idx === stepIndex ? { ...item, rating } : item)),
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Puan kaydedilemedi.");
    }
  }

  async function saveProfileEdit(profile: CapabilityProfile) {
    const parsedScore = Number(scoreDraft);
    try {
      await updateCapability({
        targetType: profile.targetType,
        targetId: profile.targetId,
        model: profile.model,
        label: profile.label,
        domain: profile.domain,
        score: Number.isFinite(parsedScore) ? parsedScore : profile.score,
        managerNotes: noteDraft,
      });
      setEditingProfileId(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Profil güncellenemedi.");
    }
  }

  const readyCliTools = cliTools.filter((t) => t.state === "ready");
  const cursorStatus = cliTools.find((t) => t.id === "cursor");

  return (
    <section className="panel panel-wide">
      <div className="panel-head">
        <div>
          <h2>Yönetici Ajan (Otonom Yönlendirme)</h2>
          <p className="muted small">
            Preset verilmezse kanal, ajan ve modeli yönetici seçer; isterseniz planı değiştirip
            müdahale edebilirsiniz. Her çalışma yetenek belleğini günceller.
          </p>
        </div>
        <div className="row-actions">
          <button
            type="button"
            className={tab === "session" ? "primary" : "ghost"}
            onClick={() => setTab("session")}
          >
            Oturum
          </button>
          <button
            type="button"
            className={tab === "memory" ? "primary" : "ghost"}
            onClick={() => {
              setTab("memory");
              void loadData().catch(() => undefined);
            }}
          >
            Yetenek belleği ({profiles.length})
          </button>
        </div>
      </div>

      {cursorStatus && cursorStatus.state !== "ready" && (
        <div className="ollama-note warn">
          <strong>Cursor CLI durumu:</strong>{" "}
          {cursorStatus.state === "auth_required"
            ? "Kurulu ancak giriş yapılmamış. Terminalde 'agent login' çalıştırın, ardından Oturumlu Araçlar ekranından durumu yenileyin."
            : cursorStatus.loginHint}
        </div>
      )}

      {tab === "memory" ? (
        <div className="run-steps-section">
          <p className="muted small">
            Yönetici ajanlar bu tablodaki skor ve gözlem notlarına bakarak gelecekteki görevlerde
            hangi kanal, ajan ve modeli seçeceğine karar verir.
          </p>

          {profiles.length === 0 ? (
            <p className="muted">
              Henüz kayıtlı ölçüm yok. Oturum sekmesinden bir görev çalıştırdığınızda otomatik
              oluşur.
            </p>
          ) : (
            <ul className="provider-list">
              {profiles.map((profile) => {
                const editing = editingProfileId === profile.id;
                return (
                  <li key={profile.id} className="cli-tool-item">
                    <div className="cli-tool-info" style={{ flex: 1 }}>
                      <div className="cli-tool-title">
                        <strong>{profile.label}</strong>
                        <span className="badge-muted">{domainLabels[profile.domain] ?? profile.domain}</span>
                        <span className="status-pill ready">
                          Skor: {Math.round(profile.score * 100)}%
                        </span>
                      </div>
                      <div className="small muted">
                        Kanal: {profile.targetType} · Başarılı: {profile.successCount} · Hata:{" "}
                        {profile.failureCount} · Ort. süre: {(profile.avgLatencyMs / 1000).toFixed(1)}s
                        · 👍 {profile.userThumbsUp} / 👎 {profile.userThumbsDown}
                        {profile.overrideCount > 0 && ` · Müdahale: ${profile.overrideCount}`}
                      </div>
                      {editing ? (
                        <div className="provider-form" style={{ marginTop: 8 }}>
                          <label>
                            Skor (0.05 – 0.99)
                            <input
                              value={scoreDraft}
                              onChange={(e) => setScoreDraft(e.target.value)}
                            />
                          </label>
                          <label>
                            Yönetici gözlem notu
                            <textarea
                              rows={2}
                              value={noteDraft}
                              onChange={(e) => setNoteDraft(e.target.value)}
                            />
                          </label>
                          <div className="row-actions">
                            <button
                              type="button"
                              className="primary"
                              onClick={() => void saveProfileEdit(profile)}
                            >
                              Kaydet
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              onClick={() => setEditingProfileId(null)}
                            >
                              Vazgeç
                            </button>
                          </div>
                        </div>
                      ) : (
                        profile.managerNotes && (
                          <div className="small" style={{ color: "#c9d6ea" }}>
                            Not: {profile.managerNotes}
                          </div>
                        )
                      )}
                    </div>
                    {!editing && (
                      <button
                        type="button"
                        className="ghost"
                        onClick={() => {
                          setEditingProfileId(profile.id);
                          setNoteDraft(profile.managerNotes);
                          setScoreDraft(String(profile.score));
                        }}
                      >
                        Not / Skor düzenle
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : (
        <>
          <form
            className="provider-form"
            onSubmit={(e) => {
              e.preventDefault();
              void runExecution();
            }}
          >
            <div className="compare-controls">
              <label>
                Preset (isteğe bağlı)
                <select
                  value={selectedPresetId}
                  onChange={(e) => setSelectedPresetId(e.target.value)}
                  disabled={running || planning}
                >
                  {presets.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Çalışma klasörü
                <input
                  value={workspaceDir}
                  onChange={(e) => onWorkspaceChange(e.target.value)}
                  disabled={running || planning}
                />
              </label>
            </div>

            <label>
              Yöneticiye görev ver
              <textarea
                value={task}
                onChange={(e) => setTask(e.target.value)}
                placeholder="Örn. Bu projedeki server/src/tools.ts dosyasını inceleyip güvenlik iyileştirmeleri öner…"
                rows={3}
                disabled={running || planning}
              />
            </label>

            {error && <p className="error">{error}</p>}

            <div className="row-actions">
              <button
                type="button"
                className="ghost"
                disabled={!task.trim() || planning || running}
                onClick={() => void handlePlanOnly()}
              >
                {planning ? "Planlanıyor…" : "Planla (önce incele)"}
              </button>
              {running ? (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => abortRef.current?.abort()}
                >
                  Durdur
                </button>
              ) : (
                <button type="submit" className="primary" disabled={!task.trim() || planning}>
                  Otonom çalıştır
                </button>
              )}
            </div>
          </form>

          {plan && (
            <div className="flow-node">
              <div className="flow-node-head">
                <div>
                  <strong>Yönetici Yönlendirme Planı</strong>{" "}
                  <span className="badge-muted">{plan.domainLabel}</span>{" "}
                  <span className="status-pill ready">
                    {plan.decidedBy === "user_override"
                      ? "Kullanıcı müdahalesi"
                      : plan.decidedBy === "preset"
                        ? `Preset: ${plan.presetName}`
                        : "Otonom karar"}
                  </span>
                </div>
                {!running && (
                  <button
                    type="button"
                    className="primary"
                    onClick={() => void runExecution(plan)}
                  >
                    Planı onayla ve çalıştır
                  </button>
                )}
              </div>
              <p className="small muted">{plan.reasoning}</p>

              <div className="run-steps-list">
                {plan.steps.map((step, index) => (
                  <div key={step.id} className="compare-card">
                    <div className="compare-card-head">
                      <strong>{step.name}</strong>
                      <span className="muted small">
                        Skor: {Math.round(step.score * 100)}%
                      </span>
                    </div>
                    <p className="small muted">{step.reason}</p>

                    <div className="compare-controls">
                      <label className="small muted">
                        Kanal (müdahale edilebilir)
                        <select
                          value={step.targetType}
                          disabled={running}
                          onChange={(e) =>
                            changePlannedTargetType(index, e.target.value as StepTargetType)
                          }
                        >
                          <option value="cli" disabled={readyCliTools.length === 0}>
                            Oturumlu araç (CLI)
                          </option>
                          <option value="agent" disabled={modelOptions.length === 0}>
                            Ajan
                          </option>
                          <option value="model" disabled={modelOptions.length === 0}>
                            Doğrudan model
                          </option>
                        </select>
                      </label>

                      {step.targetType === "cli" && (
                        <label className="small muted">
                          Oturumlu araç
                          <select
                            value={step.targetId}
                            disabled={running}
                            onChange={(e) => {
                              const tool = cliTools.find((t) => t.id === e.target.value);
                              updatePlannedStep(index, {
                                targetId: e.target.value,
                                targetLabel: tool?.name ?? e.target.value,
                                model: tool?.models?.[0] ?? null,
                              });
                            }}
                          >
                            {readyCliTools.map((tool) => (
                              <option key={tool.id} value={tool.id}>
                                {tool.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      {step.targetType === "agent" && (
                        <label className="small muted">
                          Ajan
                          <select
                            value={step.targetId}
                            disabled={running}
                            onChange={(e) => {
                              const ag = agents.find((a) => a.id === e.target.value);
                              updatePlannedStep(index, {
                                targetId: e.target.value,
                                targetLabel: `${ag?.name ?? e.target.value} · ${step.model ?? ""}`,
                              });
                            }}
                          >
                            {agents.map((agent) => (
                              <option key={agent.id} value={agent.id}>
                                {agent.name} · {agent.role}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      {step.targetType === "model" && (
                        <label className="small muted">
                          Model
                          <select
                            value={
                              step.providerId && step.model
                                ? `${step.providerId}|${step.model}`
                                : ""
                            }
                            disabled={running}
                            onChange={(e) => {
                              const opt = modelOptions.find((o) => o.key === e.target.value);
                              if (opt) {
                                updatePlannedStep(index, {
                                  targetId: opt.providerId,
                                  providerId: opt.providerId,
                                  model: opt.model,
                                  targetLabel: opt.label,
                                });
                              }
                            }}
                          >
                            {modelOptions.map((opt) => (
                              <option key={opt.key} value={opt.key}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {liveSteps.length > 0 && (
            <div className="run-steps-list">
              {liveSteps.map((item, idx) => (
                <article key={item.step.id} className="compare-card">
                  <header className="compare-card-head">
                    <div>
                      <strong>{item.step.name}</strong>
                      <span className="muted small"> · {item.step.targetLabel}</span>
                    </div>
                    <div className="row-actions">
                      {item.latencyMs !== undefined && (
                        <span className="muted small">
                          {(item.latencyMs / 1000).toFixed(1)}s
                        </span>
                      )}
                      <span
                        className={`status-pill ${
                          item.status === "done"
                            ? "ready"
                            : item.status === "error"
                              ? "auth_required"
                              : "missing"
                        }`}
                      >
                        {item.status === "pending"
                          ? "Bekliyor"
                          : item.status === "running"
                            ? "Çalışıyor…"
                            : item.status === "done"
                              ? "Tamamlandı"
                              : "Hata"}
                      </span>
                    </div>
                  </header>
                  {item.error && <p className="error small">{item.error}</p>}
                  <pre className="step-output">
                    {item.output || (item.status === "running" ? "…" : "")}
                  </pre>
                  {item.evaluation && (
                    <div className="row-actions">
                      <span className="small muted">Bu seçimi değerlendir (öğrenme belleği):</span>
                      <button
                        type="button"
                        className={item.rating === 1 ? "primary small-btn" : "ghost small-btn"}
                        onClick={() => void handleRate(idx, item.evaluation!.id, 1)}
                      >
                        👍 İyi
                      </button>
                      <button
                        type="button"
                        className={item.rating === -1 ? "primary small-btn" : "ghost small-btn"}
                        onClick={() => void handleRate(idx, item.evaluation!.id, -1)}
                      >
                        👎 Zayıf
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
