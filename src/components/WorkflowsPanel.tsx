import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  cancelWorkflowRun,
  createWorkflow,
  deleteWorkflow,
  exportVersionedWorkflowRun,
  fetchWorkflowRun,
  fetchWorkflowRuns,
  fetchWorkflows,
  runWorkflow,
  updateWorkflow,
  type Agent,
  type CliToolStatus,
  type ModelChoice,
  type StepCondition,
  type StepMapOver,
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

type WorkflowTemplate = {
  id: string;
  label: string;
  name: string;
  description: string;
  mode: WorkflowMode;
  steps: Array<{
    name: string;
    instruction: string;
    preferredAgentId?: string;
  }>;
};

const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: "plan-build-test",
    label: "Planla → Uygula → Test Et",
    name: "Planla, Uygula ve Test Et",
    description: "Görevi önce planlar, ardından kodu üretir ve son adımda test/kalite kontrolü yapar.",
    mode: "sequential",
    steps: [
      {
        name: "Planla",
        instruction: "Görevi analiz et, etkilenecek dosyaları ve uygulama adımlarını netleştir.",
        preferredAgentId: "builtin-planlayici",
      },
      {
        name: "Uygula",
        instruction: "Önceki adımdaki plana göre temiz ve bakımı kolay çözümü uygula.",
        preferredAgentId: "builtin-kodcu",
      },
      {
        name: "Test ve Kontrol",
        instruction: "Üretilen çözümü kenar durumlar, hata olasılıkları ve test kapsamı açısından kontrol et.",
        preferredAgentId: "builtin-testci",
      },
    ],
  },
  {
    id: "team-parallel",
    label: "Takım: Yönetici + 2 Uzman",
    name: "Paralel Uzman Takımı",
    description: "Yönetici görevi parçalara böler, uzmanlar paralel çalışır ve sonuçlar birleştirilir.",
    mode: "team",
    steps: [
      {
        name: "Yönetici",
        instruction: "Görevi alt başlıklara ayır, uzmanlara dağıt ve gelen çıktıları tek bir net raporda birleştir.",
        preferredAgentId: "builtin-yonetici",
      },
      {
        name: "Kod Uzmanı",
        instruction: "Teknik uygulama ve mimari çözümü hazırla.",
        preferredAgentId: "builtin-kodcu",
      },
      {
        name: "Denetim Uzmanı",
        instruction: "Güvenlik, performans ve test risklerini değerlendir.",
        preferredAgentId: "builtin-denetci",
      },
    ],
  },
  {
    id: "review-improve",
    label: "Kod İnceleme & İyileştirme",
    name: "Kod İnceleme ve İyileştirme",
    description: "Mevcut kodu inceler, bulguları listeler ve somut iyileştirmeleri uygular.",
    mode: "sequential",
    steps: [
      {
        name: "İncele",
        instruction: "Kodda olası hataları, performans darboğazlarını ve okunabilirlik sorunlarını tespit et.",
        preferredAgentId: "builtin-denetci",
      },
      {
        name: "İyileştir",
        instruction: "Tespit edilen bulguları öncelik sırasına göre düzelt ve özeti sun.",
        preferredAgentId: "builtin-kodcu",
      },
    ],
  },
  {
    id: "research-summary",
    label: "Araştırma & Özet",
    name: "Araştırma ve Yönetici Özeti",
    description: "Proje bağlamını tarar ve karar almaya hazır kısa bir yönetici özeti üretir.",
    mode: "sequential",
    steps: [
      {
        name: "Derin Analiz",
        instruction: "İlgili dosyaları ve teknik detayları kapsamlı şekilde analiz et.",
        preferredAgentId: "builtin-planlayici",
      },
      {
        name: "Özet ve Öneriler",
        instruction: "Analiz çıktısını maddeler halinde net bir eylem planına dönüştür.",
        preferredAgentId: "builtin-yonetici",
      },
    ],
  },
];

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

function makeEmptyStep(index: number, agents: Agent[], preferredAgentId?: string): WorkflowStep {
  const matchedAgent = preferredAgentId
    ? agents.find((a) => a.id === preferredAgentId)
    : undefined;
  return {
    id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${index}`,
    name: `Adım ${index + 1}`,
    instruction: "",
    targetType: "agent",
    agentId: matchedAgent?.id ?? agents[0]?.id ?? null,
    providerId: null,
    model: null,
    cliToolId: null,
    systemPrompt: "",
    condition: "always",
    maxLoops: 1,
    mapOver: "none",
  };
}

function getStepIssue(step: WorkflowStep): string | null {
  if (!step.name.trim()) return "Adım adı boş bırakılamaz.";
  if (step.targetType === "agent" && !step.agentId) return "Bir ajan seçilmelidir.";
  if (step.targetType === "model" && (!step.providerId || !step.model)) {
    return "Bir model seçilmelidir.";
  }
  if (step.targetType === "cli" && !step.cliToolId) return "Bir oturumlu CLI aracı seçilmelidir.";
  return null;
}

function formatRunDate(raw: string): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString("tr-TR", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function WorkflowsPanel({
  agents,
  cliTools,
  modelOptions,
  defaultModelKey,
  workspaceDir,
  onWorkspaceChange,
}: Props) {
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [search, setSearch] = useState("");
  const [selectedWorkflowId, setSelectedWorkflowId] = useState("");
  const [runs, setRuns] = useState<WorkflowRunSummary[]>([]);
  const [inspectedRun, setInspectedRun] = useState<WorkflowRunDetail | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedStep, setCopiedStep] = useState<number | null>(null);
  const [exportCategory, setExportCategory] = useState("icerik");

  // Çalıştırma durumu
  const [taskInput, setTaskInput] = useState("");
  const [fallbackModelKey, setFallbackModelKey] = useState(defaultModelKey);
  const [running, setRunning] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState<WorkflowRunStatus | null>(null);
  const [liveSteps, setLiveSteps] = useState<LiveStep[]>([]);
  const [runError, setRunError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Modal editör durumu
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [wfName, setWfName] = useState("");
  const [wfDesc, setWfDesc] = useState("");
  const [wfMode, setWfMode] = useState<WorkflowMode>("sequential");
  const [wfSteps, setWfSteps] = useState<WorkflowStep[]>([]);
  const [expandedPromptIds, setExpandedPromptIds] = useState<Record<string, boolean>>({});
  const [editorError, setEditorError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Silme onayı
  const [deleteTarget, setDeleteTarget] = useState<Workflow | null>(null);
  const [deleting, setDeleting] = useState(false);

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

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!editorOpen && !deleteTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (deleteTarget && !deleting) {
        setDeleteTarget(null);
      } else if (editorOpen && !saving) {
        setEditorOpen(false);
        setEditorError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editorOpen, deleteTarget, saving, deleting]);

  const filteredWorkflows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return workflows;
    return workflows.filter((wf) => {
      const hay = [
        wf.name,
        wf.description,
        wf.mode === "team" ? "takım team" : "sıralı sequential",
        ...wf.steps.map((s) => s.name),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [workflows, search]);

  const selectedWorkflow = workflows.find((w) => w.id === selectedWorkflowId) ?? null;

  const validationIssues = useMemo(() => {
    const issues: string[] = [];
    if (!wfName.trim()) issues.push("İş akışı adı gereklidir.");
    if (wfSteps.length === 0) issues.push("En az 1 adım eklenmelidir.");
    if (wfMode === "team" && wfSteps.length < 3) {
      issues.push("Takım kipinde 1 yönetici ve en az 2 uzman (toplam 3 adım) gereklidir.");
    }
    wfSteps.forEach((step, idx) => {
      const issue = getStepIssue(step);
      if (issue) {
        issues.push(`Adım ${idx + 1} (${step.name || "Adsız"}): ${issue}`);
      }
    });
    return issues;
  }, [wfName, wfMode, wfSteps]);

  function openCreateModal() {
    setEditingId(null);
    setWfName("");
    setWfDesc("");
    setWfMode("sequential");
    setWfSteps([
      { ...makeEmptyStep(0, agents, "builtin-planlayici"), name: "Planla", instruction: "Görevi adımlara böl." },
      { ...makeEmptyStep(1, agents, "builtin-kodcu"), name: "Uygula", instruction: "Planı temel alarak çözümü üret." },
    ]);
    setExpandedPromptIds({});
    setEditorError(null);
    setEditorOpen(true);
  }

  function openEditModal(wf: Workflow) {
    setEditingId(wf.id);
    setWfName(wf.name);
    setWfDesc(wf.description);
    setWfMode(wf.mode);
    const clonedSteps = wf.steps.map((s) => ({ ...s }));
    setWfSteps(clonedSteps);
    const expanded: Record<string, boolean> = {};
    for (const s of clonedSteps) {
      if (s.systemPrompt?.trim()) expanded[s.id] = true;
    }
    setExpandedPromptIds(expanded);
    setEditorError(null);
    setEditorOpen(true);
  }

  function openDuplicateModal(wf: Workflow) {
    setEditingId(null);
    setWfName(`${wf.name} (Kopya)`);
    setWfDesc(wf.description);
    setWfMode(wf.mode);
    const clonedSteps = wf.steps.map((s, idx) => ({
      ...s,
      id: `step-${Date.now()}-${idx}`,
    }));
    setWfSteps(clonedSteps);
    const expanded: Record<string, boolean> = {};
    for (const s of clonedSteps) {
      if (s.systemPrompt?.trim()) expanded[s.id] = true;
    }
    setExpandedPromptIds(expanded);
    setEditorError(null);
    setEditorOpen(true);
  }

  function applyTemplate(tpl: WorkflowTemplate) {
    setWfName(tpl.name);
    setWfDesc(tpl.description);
    setWfMode(tpl.mode);
    setWfSteps(
      tpl.steps.map((s, idx) => ({
        ...makeEmptyStep(idx, agents, s.preferredAgentId),
        name: s.name,
        instruction: s.instruction,
      })),
    );
    setExpandedPromptIds({});
    setEditorError(null);
  }

  function handleModeChange(nextMode: WorkflowMode) {
    setWfMode(nextMode);
    if (nextMode === "team" && wfSteps.length < 3) {
      setWfSteps((current) => {
        const next = [...current];
        while (next.length < 3) {
          const idx = next.length;
          next.push({
            ...makeEmptyStep(idx, agents),
            name: idx === 0 ? "Yönetici" : `Uzman #${idx}`,
          });
        }
        return next;
      });
    }
  }

  function closeEditor() {
    if (saving) return;
    setEditorOpen(false);
    setEditorError(null);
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
    if (next < 0 || next >= wfSteps.length) return;
    setWfSteps((current) => {
      const copy = [...current];
      const [item] = copy.splice(index, 1);
      copy.splice(next, 0, item);
      return copy;
    });
  }

  function duplicateStep(index: number) {
    setWfSteps((current) => {
      const target = current[index];
      if (!target) return current;
      const copy: WorkflowStep = {
        ...target,
        id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: `${target.name} (Kopya)`,
      };
      const next = [...current];
      next.splice(index + 1, 0, copy);
      return next;
    });
  }

  function removeStep(index: number) {
    setWfSteps((current) => current.filter((_, idx) => idx !== index));
  }

  async function saveWorkflow(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (validationIssues.length > 0) {
      setEditorError(validationIssues[0]);
      return;
    }
    setEditorError(null);
    setSaving(true);
    try {
      const payload = {
        name: wfName.trim(),
        description: wfDesc.trim(),
        mode: wfMode,
        steps: wfSteps.map((s) => ({
          ...s,
          name: s.name.trim(),
          instruction: s.instruction.trim(),
          systemPrompt: s.systemPrompt.trim(),
        })),
      };
      const res = editingId
        ? await updateWorkflow(editingId, payload)
        : await createWorkflow(payload);
      await loadAll();
      setSelectedWorkflowId(res.workflow.id);
      setNotice(
        editingId
          ? `"${res.workflow.name}" iş akışı güncellendi.`
          : `"${res.workflow.name}" iş akışı oluşturuldu.`,
      );
      setEditorOpen(false);
      setEditingId(null);
    } catch (error) {
      setEditorError(error instanceof Error ? error.message : "İş akışı kaydedilemedi.");
    } finally {
      setSaving(false);
    }
  }

  async function confirmDeleteWorkflow() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setRunError(null);
    try {
      const deletedName = deleteTarget.name;
      await deleteWorkflow(deleteTarget.id);
      setDeleteTarget(null);
      setNotice(`"${deletedName}" iş akışı silindi.`);
      await loadAll();
    } catch (error) {
      setRunError(error instanceof Error ? error.message : "İş akışı silinemedi.");
    } finally {
      setDeleting(false);
    }
  }

  async function handleStartRun(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedWorkflow || !taskInput.trim() || running) return;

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
    setNotice("İş akışı iptal edildi.");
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

  async function copyOutput(stepIndex: number, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedStep(stepIndex);
      window.setTimeout(() => setCopiedStep((cur) => (cur === stepIndex ? null : cur)), 1500);
    } catch {
      // yoksay
    }
  }

  const targetSummary = (step: WorkflowStep) => {
    if (step.targetType === "cli") {
      const tool = cliTools.find((t) => t.id === step.cliToolId);
      return `CLI: ${tool?.name ?? step.cliToolId ?? "?"}`;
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
    <section className="wf-page">
      <div className="cli-page-head">
        <div className="cli-head-info">
          <div className="cli-head-title-row">
            <h2>İş Akışları ve Takım</h2>
            <span className="agents-count-pill">{workflows.length} akış</span>
            {runs.length > 0 && <span className="agents-count-pill">{runs.length} geçmiş kayıt</span>}
          </div>
          <p className="muted small">
            Sıralı veya paralel takım akışları tasarlayın; her adıma ajan, model ya da oturumlu CLI aracı atayıp canlı çalıştırın.
          </p>
        </div>

        <div className="agents-head-actions">
          <div className="agents-search-wrap">
            <input
              className="agents-search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Akış, kip veya adım ara..."
            />
            {search && (
              <button
                type="button"
                className="task-search-clear"
                title="Aramayı temizle"
                onClick={() => setSearch("")}
              >
                ×
              </button>
            )}
          </div>
          <button
            type="button"
            className="studio-btn primary agents-create-btn"
            disabled={running}
            onClick={openCreateModal}
          >
            + Yeni Akış
          </button>
        </div>
      </div>

      {notice && (
        <div className="agents-notice-banner" role="status">
          <span>✓ {notice}</span>
          <button type="button" className="icon-btn" onClick={() => setNotice(null)} title="Kapat">
            ×
          </button>
        </div>
      )}

      {filteredWorkflows.length === 0 ? (
        <div className="agents-empty-state">
          <div className="agents-empty-title">
            {workflows.length === 0
              ? "Henüz tanımlı iş akışı yok"
              : "Aramanızla eşleşen iş akışı bulunamadı"}
          </div>
          <p className="muted small">
            {workflows.length === 0
              ? "Birden fazla ajanı sıralı veya takım halinde çalıştırmak için ilk iş akışınızı oluşturun."
              : "Farklı bir arama terimi deneyebilir veya yeni bir iş akışı oluşturabilirsiniz."}
          </p>
          <button type="button" className="studio-btn primary" onClick={openCreateModal}>
            + Yeni İş Akışı Oluştur
          </button>
        </div>
      ) : (
        <div className="wf-selector-grid">
          {filteredWorkflows.map((wf) => {
            const isSelected = wf.id === selectedWorkflowId;
            return (
              <div
                key={wf.id}
                className={isSelected ? "wf-selector-card selected" : "wf-selector-card"}
                onClick={() => !running && setSelectedWorkflowId(wf.id)}
              >
                <div className="wf-selector-head">
                  <strong className="wf-selector-name">{wf.name}</strong>
                  <span className={wf.mode === "team" ? "agent-badge manager" : "agent-badge"}>
                    {wf.mode === "team" ? "Takım" : "Sıralı"}
                  </span>
                </div>
                <p className="wf-selector-desc">
                  {wf.description || `${wf.steps.length} adımlı iş akışı`}
                </p>
                <div className="wf-selector-foot">
                  <span className="small muted">{wf.steps.length} adım</span>
                  <div className="wf-selector-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="studio-btn wf-mini-btn"
                      disabled={running}
                      onClick={() => openEditModal(wf)}
                    >
                      Düzenle
                    </button>
                    <button
                      type="button"
                      className="studio-btn wf-mini-btn"
                      disabled={running}
                      onClick={() => openDuplicateModal(wf)}
                    >
                      Kopyala
                    </button>
                    <button
                      type="button"
                      className="studio-btn danger-btn wf-mini-btn"
                      disabled={running}
                      onClick={() => setDeleteTarget(wf)}
                    >
                      Sil
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {selectedWorkflow && (
        <form className="wf-run-card" onSubmit={handleStartRun}>
          <div className="wf-section-head">
            <div>
              <h3>Akışı Çalıştır: {selectedWorkflow.name}</h3>
              {selectedWorkflow.description && (
                <p className="muted small">{selectedWorkflow.description}</p>
              )}
            </div>
            {liveStatus && !inspectedRun && (
              <span className={`status-pill ${statusPillClass(liveStatus)}`}>
                {RUN_STATUS_LABEL[liveStatus]}
              </span>
            )}
          </div>

          <div className="wf-flow-preview">
            {selectedWorkflow.steps.map((step, idx) => (
              <span key={step.id} className="flow-chip-wrap">
                {idx > 0 && (
                  <span className="muted">
                    {selectedWorkflow.mode === "team" && idx > 1 ? "∥" : "→"}
                  </span>
                )}
                <span className="wf-flow-chip">
                  <strong>
                    {idx + 1}. {step.name}
                  </strong>
                  <small className="muted"> · {targetSummary(step)}</small>
                </span>
              </span>
            ))}
          </div>

          <div className="agent-form-grid">
            <label className="agent-field">
              <span className="agent-field-label">Varsayılan Model (ajan adımları için)</span>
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
            <div className="agent-field">
              <span className="agent-field-label">Çalışma Klasörü</span>
              <div className="wf-workspace-box">
                <WorkspacePicker
                  value={workspaceDir}
                  disabled={running}
                  onChange={onWorkspaceChange}
                />
              </div>
            </div>
          </div>

          <label className="agent-field">
            <span className="agent-field-label">Görev Talimatı *</span>
            <textarea
              value={taskInput}
              onChange={(e) => setTaskInput(e.target.value)}
              placeholder="İş akışına verilecek görevi ayrıntılı şekilde yazın…"
              rows={3}
              disabled={running}
            />
          </label>

          {runError && <div className="agents-error-banner">{runError}</div>}

          <div className="wf-run-actions">
            {running ? (
              <button
                type="button"
                className="studio-btn danger-btn"
                onClick={() => void handleCancelRun()}
              >
                ■ Akışı Durdur
              </button>
            ) : (
              <button
                type="submit"
                className="studio-btn primary"
                disabled={!selectedWorkflow || !taskInput.trim()}
              >
                ▶ Akışı Başlat
              </button>
            )}
          </div>
        </form>
      )}

      {displayedSteps.length > 0 && (
        <div className="wf-output-section">
          <div className="wf-section-head">
            <div className="cli-head-title-row">
              <h3>
                {inspectedRun
                  ? `Geçmiş Kayıt: ${inspectedRun.run.workflowName}`
                  : "Canlı Adım Çıktıları"}
              </h3>
              {inspectedRun && (
                <span className={`status-pill ${statusPillClass(inspectedRun.run.status)}`}>
                  {RUN_STATUS_LABEL[inspectedRun.run.status]}
                </span>
              )}
            </div>
            {(() => {
              const exportRunId = inspectedRun?.run.id ?? (!running && activeRunId ? activeRunId : null);
              if (!exportRunId && !inspectedRun) return null;
              return (
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                {exportRunId && (
                  <>
                    <select
                      className="studio-select"
                      value={exportCategory}
                      onChange={(e) => setExportCategory(e.target.value)}
                      aria-label="Dışa aktarma kategorisi"
                      style={{ width: "auto", minHeight: 30, fontSize: 12 }}
                    >
                      <option value="icerik">icerik</option>
                      <option value="belge">belge</option>
                      <option value="rapor">rapor</option>
                      <option value="ozet">ozet</option>
                    </select>
                    <button
                      type="button"
                      className="studio-btn primary"
                      onClick={async () => {
                        try {
                          const res = await exportVersionedWorkflowRun(exportRunId, {
                            workspaceDir: workspaceDir.trim() || undefined,
                            category: exportCategory,
                          });
                          setNotice(`Sürümlü dışa aktarıldı: exports/${res.category}/${res.filename}`);
                        } catch (err) {
                          setRunError(err instanceof Error ? err.message : "Dışa aktarılamadı.");
                        }
                      }}
                    >
                      Kaynaklı Dışa Aktar (v+)
                    </button>
                  </>
                )}
                {inspectedRun && (
                  <button
                    type="button"
                    className="studio-btn"
                    onClick={() => setInspectedRun(null)}
                  >
                    × İncelemeyi Kapat
                  </button>
                )}
              </div>
              );
            })()}
          </div>

          <div className="wf-output-list">
            {displayedSteps.map((step) => (
              <article key={step.stepIndex} className="wf-output-card">
                <header className="wf-output-head">
                  <div className="wf-step-title-wrap">
                    <span className="step-index-pill">{step.stepIndex + 1}</span>
                    <div>
                      <strong>{step.stepName}</strong>
                      <span className="muted small"> · {step.targetLabel}</span>
                    </div>
                  </div>
                  <div className="wf-step-controls">
                    {step.output && (
                      <button
                        type="button"
                        className="copy-mini-btn"
                        onClick={() => void copyOutput(step.stepIndex, step.output)}
                      >
                        {copiedStep === step.stepIndex ? "Kopyalandı ✓" : "Kopyala"}
                      </button>
                    )}
                    <span className={`status-pill ${statusPillClass(step.status)}`}>
                      {STEP_STATUS_LABEL[step.status]}
                    </span>
                  </div>
                </header>
                {step.error && <div className="agents-error-banner">{step.error}</div>}
                <pre className="wf-step-output">
                  {step.output ||
                    (step.status === "running" ? "Çıktı üretiliyor…" : "Henüz çıktı yok.")}
                </pre>
              </article>
            ))}
          </div>
        </div>
      )}

      <div className="wf-history-section">
        <div className="wf-section-head">
          <h3>Akış Geçmişi</h3>
          <span className="small muted">{runs.length} kayıt</span>
        </div>

        {runs.length === 0 ? (
          <div className="cli-models-empty">Henüz çalıştırılmış iş akışı yok.</div>
        ) : (
          <div className="wf-history-list">
            {runs.map((run) => {
              const isInspected = inspectedRun?.run.id === run.id;
              return (
                <div
                  key={run.id}
                  className={isInspected ? "wf-history-card active" : "wf-history-card"}
                >
                  <div className="wf-history-main">
                    <div className="cli-card-title-row">
                      <strong>{run.workflowName}</strong>
                      <span className={`status-pill ${statusPillClass(run.status)}`}>
                        {RUN_STATUS_LABEL[run.status]}
                      </span>
                      <span className="agent-badge">
                        {run.mode === "team" ? "Takım" : "Sıralı"}
                      </span>
                      <span className="small muted">{formatRunDate(run.startedAt)}</span>
                    </div>
                    <div className="wf-history-input">{run.input}</div>
                  </div>
                  <button
                    type="button"
                    className={isInspected ? "studio-btn active" : "studio-btn"}
                    onClick={() => void openHistoryRun(run.id)}
                  >
                    {isInspected ? "İnceleniyor" : "İncele"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* ADD / EDIT / DUPLICATE WORKFLOW MODAL */}
      {editorOpen && (
        <div
          className="modal-backdrop agent-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeEditor();
          }}
        >
          <form className="agent-modal-card wf-modal-card" onSubmit={saveWorkflow}>
            <div className="agent-modal-head">
              <div>
                <h3>{editingId ? "İş Akışını Düzenle" : "Yeni İş Akışı Oluştur"}</h3>
                <p className="muted small">
                  {editingId
                    ? "Akış bilgilerini, kipini ve adımlarını güncelleyin."
                    : "Hazır şablonlardan biriyle başlayın veya adımları kendiniz kurgulayın."}
                </p>
              </div>
              <button type="button" className="icon-btn" onClick={closeEditor} title="Kapat (Esc)">
                ×
              </button>
            </div>

            <div className="agent-modal-body">
              {!editingId && (
                <div className="agent-template-strip">
                  <span className="agent-field-label">Hızlı şablonlar</span>
                  <div className="agent-template-chips">
                    {WORKFLOW_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        className="agent-template-chip"
                        onClick={() => applyTemplate(tpl)}
                      >
                        ✦ {tpl.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="agent-form-grid">
                <label className="agent-field">
                  <span className="agent-field-label">Akış Adı *</span>
                  <input
                    autoFocus
                    value={wfName}
                    onChange={(e) => setWfName(e.target.value)}
                    placeholder="Örn. Codex + Yerel Model İnceleme"
                    required
                  />
                </label>
                <label className="agent-field">
                  <span className="agent-field-label">Çalışma Kipi</span>
                  <select
                    value={wfMode}
                    onChange={(e) => handleModeChange(e.target.value as WorkflowMode)}
                  >
                    <option value="sequential">Sıralı akış (Adım 1 → 2 → 3)</option>
                    <option value="team">Takım kipi (Yönetici + Paralel Uzmanlar)</option>
                  </select>
                </label>
              </div>

              <label className="agent-field">
                <span className="agent-field-label">Açıklama</span>
                <input
                  value={wfDesc}
                  onChange={(e) => setWfDesc(e.target.value)}
                  placeholder="Bu iş akışı hangi senaryo için kullanılacak?"
                />
              </label>

              {wfMode === "team" && (
                <div className="cli-hint-box">
                  <span className="cli-hint-icon">ℹ</span>
                  <span>
                    Takım kipinde <strong>1. adım Yönetici</strong> (görevi böler ve sonuçları birleştirir), sonraki adımlar <strong>Uzmanlar</strong> olarak paralel çalışır (en az 2 uzman gereklidir).
                  </span>
                </div>
              )}

              {wfSteps.length > 0 && (
                <div className="wf-flow-preview">
                  {wfSteps.map((step, idx) => (
                    <span key={step.id} className="flow-chip-wrap">
                      {idx > 0 && (
                        <span className="muted">
                          {wfMode === "team" && idx > 1 ? "∥" : "→"}
                        </span>
                      )}
                      <span
                        className={
                          getStepIssue(step) ? "wf-flow-chip invalid" : "wf-flow-chip"
                        }
                      >
                        <strong>
                          {idx + 1}. {step.name.trim() || "Adsız"}
                        </strong>
                        <small className="muted"> · {targetSummary(step)}</small>
                      </span>
                    </span>
                  ))}
                </div>
              )}

              <div className="wf-steps-editor">
                {wfSteps.map((step, index) => {
                  const stepModelKey =
                    step.providerId && step.model ? `${step.providerId}|${step.model}` : "";
                  const hasSavedMissingModel =
                    Boolean(stepModelKey) &&
                    !modelOptions.some((opt) => opt.key === stepModelKey);
                  const stepIssue = getStepIssue(step);
                  const promptOpen = Boolean(expandedPromptIds[step.id]);

                  return (
                    <div key={step.id} className="wf-step-wrap">
                      {index > 0 && (
                        <div className="wf-step-connector">
                          <span>{wfMode === "team" && index > 1 ? "∥" : "↓"}</span>
                        </div>
                      )}
                      <div className={stepIssue ? "wf-step-card has-issue" : "wf-step-card"}>
                        <div className="wf-step-head">
                          <div className="wf-step-title-wrap">
                            <span className="step-index-pill">{index + 1}</span>
                            <strong>
                              {wfMode === "team"
                                ? index === 0
                                  ? "Yönetici"
                                  : `Uzman #${index}`
                                : `Adım ${index + 1}`}
                            </strong>
                            {stepIssue && (
                              <span className="wf-step-issue-pill">{stepIssue}</span>
                            )}
                          </div>
                          <div className="wf-step-controls">
                            <button
                              type="button"
                              className="studio-btn wf-mini-btn"
                              title="Yukarı taşı"
                              disabled={index === 0}
                              onClick={() => moveStep(index, -1)}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="studio-btn wf-mini-btn"
                              title="Aşağı taşı"
                              disabled={index === wfSteps.length - 1}
                              onClick={() => moveStep(index, 1)}
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              className="studio-btn wf-mini-btn"
                              title="Adımı kopyala"
                              onClick={() => duplicateStep(index)}
                            >
                              Kopyala
                            </button>
                            <button
                              type="button"
                              className="studio-btn danger-btn wf-mini-btn"
                              disabled={wfSteps.length <= 1}
                              onClick={() => removeStep(index)}
                            >
                              Sil
                            </button>
                          </div>
                        </div>

                        <div className="agent-form-grid">
                          <label className="agent-field">
                            <span className="agent-field-label">Adım Adı *</span>
                            <input
                              value={step.name}
                              onChange={(e) => updateStep(index, { name: e.target.value })}
                              required
                            />
                          </label>
                          <label className="agent-field">
                            <span className="agent-field-label">Hedef Türü</span>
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
                          <div className="agent-form-grid">
                            <label className="agent-field">
                              <span className="agent-field-label">Ajan *</span>
                              <select
                                value={step.agentId ?? ""}
                                onChange={(e) =>
                                  updateStep(index, { agentId: e.target.value || null })
                                }
                              >
                                <option value="">Ajan seçin</option>
                                {agents.map((agent) => (
                                  <option key={agent.id} value={agent.id}>
                                    {agent.name} · {agent.role}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="agent-field">
                              <span className="agent-field-label">
                                Model Geçersiz Kılma (isteğe bağlı)
                              </span>
                              <select
                                value={stepModelKey}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  const opt = modelOptions.find((o) => o.key === val);
                                  if (opt) {
                                    updateStep(index, {
                                      providerId: opt.providerId,
                                      model: opt.model,
                                    });
                                  } else if (val.includes("|")) {
                                    const sep = val.indexOf("|");
                                    updateStep(index, {
                                      providerId: val.slice(0, sep) || null,
                                      model: val.slice(sep + 1) || null,
                                    });
                                  } else {
                                    updateStep(index, { providerId: null, model: null });
                                  }
                                }}
                              >
                                <option value="">Ajanın / akışın varsayılan modeli</option>
                                {hasSavedMissingModel && (
                                  <option value={stepModelKey}>
                                    {step.model} (Kayıtlı)
                                  </option>
                                )}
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
                          <label className="agent-field">
                            <span className="agent-field-label">Model *</span>
                            <select
                              value={stepModelKey}
                              onChange={(e) => {
                                const val = e.target.value;
                                const opt = modelOptions.find((o) => o.key === val);
                                if (opt) {
                                  updateStep(index, {
                                    providerId: opt.providerId,
                                    model: opt.model,
                                  });
                                } else if (val.includes("|")) {
                                  const sep = val.indexOf("|");
                                  updateStep(index, {
                                    providerId: val.slice(0, sep) || null,
                                    model: val.slice(sep + 1) || null,
                                  });
                                } else {
                                  updateStep(index, { providerId: null, model: null });
                                }
                              }}
                            >
                              <option value="">Model seçin</option>
                              {hasSavedMissingModel && (
                                <option value={stepModelKey}>
                                  {step.model} (Kayıtlı)
                                </option>
                              )}
                              {modelOptions.map((opt) => (
                                <option key={opt.key} value={opt.key}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}

                        {step.targetType === "cli" && (
                          <label className="agent-field">
                            <span className="agent-field-label">Oturumlu Araç *</span>
                            <select
                              value={step.cliToolId ?? ""}
                              onChange={(e) =>
                                updateStep(index, { cliToolId: e.target.value || null })
                              }
                            >
                              <option value="">Araç seçin</option>
                              {cliTools.map((tool) => (
                                <option key={tool.id} value={tool.id}>
                                  {tool.name} (
                                  {tool.state === "ready"
                                    ? "Hazır"
                                    : tool.state === "auth_required"
                                      ? "Giriş gerekli"
                                      : "Kurulu değil"}
                                  )
                                </option>
                              ))}
                            </select>
                          </label>
                        )}

                        <label className="agent-field">
                          <span className="agent-field-label">Adım Talimatı</span>
                          <textarea
                            value={step.instruction}
                            onChange={(e) => updateStep(index, { instruction: e.target.value })}
                            placeholder="Bu adım önceki çıktıyla ne yapmalı?"
                            rows={2}
                          />
                        </label>

                        {wfMode === "sequential" && (
                          <div className="agent-form-grid">
                            <label className="agent-field">
                              <span className="agent-field-label">Çalışma Koşulu</span>
                              <select
                                value={step.condition ?? "always"}
                                onChange={(e) =>
                                  updateStep(index, {
                                    condition: e.target.value as StepCondition,
                                  })
                                }
                              >
                                <option value="always">Her zaman</option>
                                <option value="on_success">Önceki başarılıysa</option>
                                <option value="on_failure">Önceki hata verirse</option>
                              </select>
                            </label>
                            <label className="agent-field">
                              <span className="agent-field-label">Döngü Limiti (1-5)</span>
                              <input
                                type="number"
                                min={1}
                                max={5}
                                value={step.maxLoops ?? 1}
                                onChange={(e) =>
                                  updateStep(index, {
                                    maxLoops: Math.min(
                                      Math.max(Number(e.target.value) || 1, 1),
                                      5,
                                    ),
                                  })
                                }
                              />
                            </label>
                            <label className="agent-field">
                              <span className="agent-field-label">Paralel Dağıtım (Map)</span>
                              <select
                                value={step.mapOver ?? "none"}
                                onChange={(e) =>
                                  updateStep(index, {
                                    mapOver: e.target.value as StepMapOver,
                                  })
                                }
                              >
                                <option value="none">Kapalı</option>
                                <option value="lines">Satırlar (lines)</option>
                                <option value="files">Dosyalar (files)</option>
                              </select>
                            </label>
                          </div>
                        )}

                        <div className="wf-prompt-toggle-row">
                          <button
                            type="button"
                            className="copy-mini-btn"
                            onClick={() =>
                              setExpandedPromptIds((prev) => ({
                                ...prev,
                                [step.id]: !prev[step.id],
                              }))
                            }
                          >
                            {promptOpen
                              ? "▾ Özel sistem talimatını gizle"
                              : step.systemPrompt.trim()
                                ? "▸ Özel sistem talimatı (dolu)"
                                : "▸ + Özel sistem talimatı ekle (isteğe bağlı)"}
                          </button>
                        </div>

                        {promptOpen && (
                          <label className="agent-field">
                            <span className="agent-field-label">
                              Özel Sistem Talimatı (isteğe bağlı)
                            </span>
                            <textarea
                              value={step.systemPrompt}
                              onChange={(e) =>
                                updateStep(index, { systemPrompt: e.target.value })
                              }
                              placeholder="Bu adım için rol/ton veya çıktı kurallarını özelleştirin…"
                              rows={2}
                            />
                          </label>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {editorError && <div className="agents-error-banner">{editorError}</div>}
            </div>

            <div className="agent-modal-foot wf-modal-foot">
              <button
                type="button"
                className="studio-btn"
                onClick={() =>
                  setWfSteps((cur) => [
                    ...cur,
                    {
                      ...makeEmptyStep(cur.length, agents),
                      name:
                        wfMode === "team"
                          ? cur.length === 0
                            ? "Yönetici"
                            : `Uzman #${cur.length}`
                          : `Adım ${cur.length + 1}`,
                    },
                  ])
                }
              >
                {wfMode === "team" ? "+ Uzman Ekle" : "+ Adım Ekle"}
              </button>

              <div className="wf-editor-foot-right">
                <button
                  type="button"
                  className="studio-btn"
                  disabled={saving}
                  onClick={closeEditor}
                >
                  İptal
                </button>
                <button
                  type="submit"
                  className="studio-btn primary"
                  disabled={saving || validationIssues.length > 0}
                  title={validationIssues[0] ?? undefined}
                >
                  {saving
                    ? "Kaydediliyor…"
                    : editingId
                      ? "Değişiklikleri Kaydet"
                      : "Akışı Oluştur"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {deleteTarget && (
        <div
          className="modal-backdrop agent-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deleting) setDeleteTarget(null);
          }}
        >
          <div className="agent-confirm-card" role="alertdialog" aria-label="İş Akışını Sil">
            <h3>İş Akışını Sil</h3>
            <p className="small muted">
              <strong>{deleteTarget.name}</strong> iş akışını silmek istediğinize emin misiniz? Bu işlem geri alınamaz.
            </p>
            <div className="agent-modal-foot">
              <button
                type="button"
                className="studio-btn"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
              >
                Vazgeç
              </button>
              <button
                type="button"
                className="studio-btn danger-btn"
                disabled={deleting}
                onClick={() => void confirmDeleteWorkflow()}
              >
                {deleting ? "Siliniyor…" : "Akışı Sil"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
