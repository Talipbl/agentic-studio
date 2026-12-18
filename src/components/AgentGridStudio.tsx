import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import "../agent-grid.css";

type ChoiceOption = ModelChoice & { key: string; label: string };
export type SecondaryView =
  | null
  | "memory"
  | "agents"
  | "providers"
  | "cli-tools"
  | "compare"
  | "workflows";

type Props = {
  agents: Agent[];
  cliTools: CliToolStatus[];
  modelOptions: ChoiceOption[];
  workspaceDir: string;
  onWorkspaceChange: (dir: string) => void;
  backendHealthy: boolean;
  secondaryView: SecondaryView;
  onChangeSecondaryView: (view: SecondaryView) => void;
  renderSecondaryPanel: () => React.ReactNode;
};

type NodeStatus = "idle" | "running" | "done" | "error";

type NodeMessage = {
  from: string;
  to: string;
  time: string;
  type: "input" | "thought" | "handoff" | "output";
  text: string;
};

type NodeStepLog = {
  name: string;
  tool: string;
  duration: string;
  status: NodeStatus;
  detail: string;
};

type GridNode = {
  id: string;
  stepIndex?: number;
  name: string;
  role: string;
  model: string;
  color: string;
  x: number;
  y: number;
  status: NodeStatus;
  duration: string;
  systemPrompt: string;
  messages: NodeMessage[];
  steps: NodeStepLog[];
  jsonOutput: Record<string, unknown>;
  evaluation?: TaskEvaluation;
  rating?: 1 | -1;
};

type GridEdge = { from: string; to: string };

type TaskChatMsg = {
  sender: string;
  role: "user" | "agent";
  time: string;
  text: string;
};

type StudioTask = {
  id: string;
  title: string;
  subtitle: string;
  status: NodeStatus;
  updatedAt: string;
  presetId: string;
  plan: OrchestratorPlan | null;
  selectedNodeId: string;
  openTabs: string[];
  activeTab: string; // "chat" | nodeId
  detailSubTab: "messages" | "steps" | "json";
  chatMessages: TaskChatMsg[];
  nodes: GridNode[];
  edges: GridEdge[];
};

const STORAGE_KEY = "agentgrid_studio_tasks_v1";
const NODE_W = 196;
const NODE_H = 92;

const PALETTE_PRESETS = [
  { name: "Koordinatör", role: "Planlayıcı", color: "#3b82f6" },
  { name: "Araştırmacı", role: "Analiz / RAG", color: "#10b981" },
  { name: "Kodlayıcı", role: "Geliştirici", color: "#f59e0b" },
  { name: "Denetçi", role: "Güvenlik / QA", color: "#ec4899" },
  { name: "CLI / Araç", role: "Oturumlu Kanal", color: "#8b5cf6" },
];

function nowShort(): string {
  return new Date().toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
}

function nowFull(): string {
  return new Date().toLocaleTimeString("tr-TR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function statusLabel(s: NodeStatus): string {
  if (s === "running") return "Çalışıyor";
  if (s === "done") return "Tamamlandı";
  if (s === "error") return "Hata";
  return "Bekliyor";
}

function createBlankTask(index: number, readyLabel: string): StudioTask {
  const id = `task-${Date.now().toString(36)}-${index}`;
  const trigId = `trig_${index}`;
  const orchId = `orch_${index}`;
  return {
    id,
    title: `Görev Oturumu #${index}`,
    subtitle: "Henüz talimat gönderilmedi",
    status: "idle",
    updatedAt: nowShort(),
    presetId: "builtin-preset-auto",
    plan: null,
    selectedNodeId: orchId,
    openTabs: [orchId],
    activeTab: "chat",
    detailSubTab: "messages",
    chatMessages: [
      {
        sender: "Yönetici Ajan",
        role: "agent",
        time: nowShort(),
        text: `Çalışma alanı hazır (aktif kanal: ${readyLabel}). Aşağıya bir görev yazın; uygun kanal, ajan ve modeli seçip tuvalde canlı çalıştırayım.`,
      },
    ],
    nodes: [
      {
        id: trigId,
        name: "Sohbet Girişi",
        role: "Tetikleyici",
        model: "Sistem",
        color: "#8b5cf6",
        x: 36,
        y: 110,
        status: "idle",
        duration: "—",
        systemPrompt: "Görev sohbetinden gelen talimatı bağlamıyla Yönetici Ajana aktarır.",
        messages: [
          {
            from: "Sistem",
            to: "Sohbet Girişi",
            time: nowFull(),
            type: "thought",
            text: "Görev sohbetinden ilk talimat bekleniyor.",
          },
        ],
        steps: [],
        jsonOutput: { status: "ready" },
      },
      {
        id: orchId,
        name: "Yönetici Ajan",
        role: "Otonom Yönlendirici",
        model: readyLabel,
        color: "#3b82f6",
        x: 280,
        y: 110,
        status: "idle",
        duration: "—",
        systemPrompt:
          "Preset verilmezse kanal, ajan ve modeli yetenek belleğine göre kendisi seçer ve alt ajanlara dağıtır.",
        messages: [
          {
            from: "Yönetici Ajan",
            to: "İç Düşünce",
            time: nowFull(),
            type: "thought",
            text: `Hazır ana kanal: ${readyLabel}. Görev geldiğinde en güçlü yürütücüleri belirleyeceğim.`,
          },
        ],
        steps: [],
        jsonOutput: { mode: "autonomous", readyChannel: readyLabel },
      },
    ],
    edges: [{ from: trigId, to: orchId }],
  };
}

function loadStoredTasks(readyLabel: string): StudioTask[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StudioTask[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((t) => ({
          ...t,
          status: t.status === "running" ? "idle" : t.status,
          nodes: t.nodes.map((n) => (n.status === "running" ? { ...n, status: "idle" } : n)),
        }));
      }
    }
  } catch {
    // yoksay
  }
  return [createBlankTask(1, readyLabel)];
}

export function AgentGridStudio({
  agents,
  cliTools,
  modelOptions,
  workspaceDir,
  onWorkspaceChange,
  backendHealthy,
  secondaryView,
  onChangeSecondaryView,
  renderSecondaryPanel,
}: Props) {
  const readyCliTools = useMemo(() => cliTools.filter((t) => t.state === "ready"), [cliTools]);
  const readySummary = useMemo(() => {
    if (readyCliTools.length > 0) {
      const first = readyCliTools[0];
      return `${first.name}${first.models?.length ? ` (${first.models.length})` : ""}`;
    }
    if (modelOptions.length > 0) {
      return modelOptions[0].label;
    }
    return "Kanal bekleniyor";
  }, [readyCliTools, modelOptions]);

  const [tasks, setTasks] = useState<StudioTask[]>(() => loadStoredTasks(readySummary));
  const [activeTaskId, setActiveTaskId] = useState<string>(() => tasks[0]?.id ?? "");
  const [searchQuery, setSearchQuery] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);

  // Resizable bottom drawer state
  const [drawerHeight, setDrawerHeight] = useState(290);
  const [drawerCollapsed, setDrawerCollapsed] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const lastExpandedHeightRef = useRef(290);
  const workspaceRef = useRef<HTMLDivElement | null>(null);

  // Chat composer & presets & capabilities
  const [chatInput, setChatInput] = useState("");
  const [presets, setPresets] = useState<OrchestratorPreset[]>([]);
  const [profiles, setProfiles] = useState<CapabilityProfile[]>([]);
  const [domainLabels, setDomainLabels] = useState<Record<TaskDomain, string>>({
    coding: "Kodlama",
    debugging: "Hata ayıklama",
    architecture: "Mimari ve tasarım",
    research: "Araştırma ve analiz",
    writing: "Yazı ve özetleme",
    general: "Genel",
  });
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Memory profile editing
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [scoreDraft, setScoreDraft] = useState("0.75");

  const activeTask = useMemo(
    () => tasks.find((t) => t.id === activeTaskId) ?? tasks[0],
    [tasks, activeTaskId],
  );

  // Persist tasks to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
    } catch {
      // yoksay
    }
  }, [tasks]);

  const loadMeta = useCallback(async () => {
    const [capRes, presetRes] = await Promise.all([fetchCapabilities(), fetchPresets()]);
    setProfiles(capRes.profiles);
    setDomainLabels(capRes.domainLabels);
    setPresets(presetRes.presets);
  }, []);

  useEffect(() => {
    void loadMeta().catch(() => undefined);
  }, [loadMeta]);

  const updateTask = useCallback((taskId: string, updater: (t: StudioTask) => StudioTask) => {
    setTasks((prev) => prev.map((t) => (t.id === taskId ? updater(t) : t)));
  }, []);

  function handleCreateTask() {
    const next = createBlankTask(tasks.length + 1, readySummary);
    setTasks((prev) => [next, ...prev]);
    setActiveTaskId(next.id);
    onChangeSecondaryView(null);
  }

  function buildGraphFromPlan(
    taskId: string,
    nextPlan: OrchestratorPlan,
  ): { nextNodes: GridNode[]; nextEdges: GridEdge[] } {
    const t = nowFull();
    const triggerNode: GridNode = {
      id: `${taskId}_trig`,
      name: "Sohbet Girişi",
      role: "Tetikleyici",
      model: nextPlan.presetName ?? "Otonom",
      color: "#8b5cf6",
      x: 30,
      y: 110,
      status: "done",
      duration: "0.1s",
      systemPrompt: "Görev sohbetinden gelen talebi Yönetici Ajana devreder.",
      messages: [
        { from: "Kullanıcı", to: "Sohbet Girişi", time: t, type: "input", text: nextPlan.task },
        {
          from: "Sohbet Girişi",
          to: "Yönetici Ajan",
          time: t,
          type: "handoff",
          text: `Görev paketi (${nextPlan.domainLabel}) Yönetici Ajana aktarıldı.`,
        },
      ],
      steps: [
        {
          name: "Bağlam Enjeksiyonu",
          tool: "workspace.bind",
          duration: "10ms",
          status: "done",
          detail: workspaceDir || "Varsayılan çalışma klasörü",
        },
      ],
      jsonOutput: { planId: nextPlan.planId, domain: nextPlan.domain, workspaceDir },
    };

    const coordinatorNode: GridNode = {
      id: `${taskId}_orch`,
      name: "Yönetici Ajan",
      role: "Planlayıcı",
      model: nextPlan.decidedBy === "user_override" ? "Kullanıcı Müdahalesi" : "Yetenek Router",
      color: "#3b82f6",
      x: 260,
      y: 110,
      status: "done",
      duration: "0.1s",
      systemPrompt:
        "Envanterdeki kanal, ajan ve modelleri yetenek belleğine göre skorlar ve alt görevleri atar.",
      messages: [
        { from: "Sohbet Girişi", to: "Yönetici Ajan", time: t, type: "input", text: nextPlan.task },
        { from: "Yönetici Ajan", to: "İç Düşünce", time: t, type: "thought", text: nextPlan.reasoning },
        {
          from: "Yönetici Ajan",
          to: nextPlan.steps.map((s) => s.name).join(" → "),
          time: t,
          type: "handoff",
          text: nextPlan.steps
            .map((s, idx) => `[${idx + 1}] ${s.name} ⇒ ${s.targetLabel} (%${Math.round(s.score * 100)})`)
            .join("\n"),
        },
      ],
      steps: [
        {
          name: "Görev Alanı Sınıflandırma",
          tool: "domain.classify",
          duration: "8ms",
          status: "done",
          detail: nextPlan.domainLabel,
        },
        {
          name: "Yetenek Belleği Skorlaması",
          tool: "capabilities.rank",
          duration: "22ms",
          status: "done",
          detail: `${nextPlan.relevantProfiles.length} profil incelendi.`,
        },
      ],
      jsonOutput: {
        decidedBy: nextPlan.decidedBy,
        domain: nextPlan.domain,
        steps: nextPlan.steps.map((s) => ({
          name: s.name,
          targetType: s.targetType,
          targetLabel: s.targetLabel,
          score: s.score,
        })),
      },
    };

    const colors = ["#10b981", "#f59e0b", "#ec4899", "#06b6d4"];
    const stepNodes: GridNode[] = nextPlan.steps.map((step, idx) => ({
      id: `${taskId}_step_${idx}`,
      stepIndex: idx,
      name: step.name,
      role: step.targetType === "cli" ? "Oturumlu CLI" : step.targetType === "agent" ? "Ajan" : "Model",
      model: step.targetLabel,
      color: colors[idx % colors.length],
      x: 510 + idx * 240,
      y: nextPlan.steps.length === 1 ? 110 : 45 + (idx % 2) * 140,
      status: "idle",
      duration: "—",
      systemPrompt: step.instruction,
      messages: [
        {
          from: "Yönetici Ajan",
          to: step.name,
          time: t,
          type: "input",
          text: `${step.instruction}\n\nSeçim gerekçesi: ${step.reason}`,
        },
      ],
      steps: [
        {
          name: "Kanal Ataması",
          tool: `${step.targetType}.${step.targetId}`,
          duration: "—",
          status: "idle",
          detail: step.targetLabel,
        },
      ],
      jsonOutput: {
        targetType: step.targetType,
        targetId: step.targetId,
        model: step.model,
        score: step.score,
      },
    }));

    const nextEdges: GridEdge[] = [{ from: triggerNode.id, to: coordinatorNode.id }];
    if (stepNodes.length > 0) {
      nextEdges.push({ from: coordinatorNode.id, to: stepNodes[0].id });
      for (let i = 1; i < stepNodes.length; i++) {
        nextEdges.push({ from: stepNodes[i - 1].id, to: stepNodes[i].id });
      }
    }

    return { nextNodes: [triggerNode, coordinatorNode, ...stepNodes], nextEdges };
  }

  async function planActiveTask(promptText: string) {
    if (!activeTask || !promptText.trim() || planning || runningTaskId) return;
    setError(null);
    setPlanning(true);
    const taskId = activeTask.id;
    try {
      const res = await planTask({
        task: promptText.trim(),
        workspaceDir: workspaceDir.trim() || undefined,
        presetId: activeTask.presetId || null,
      });
      const { nextNodes, nextEdges } = buildGraphFromPlan(taskId, res.plan);
      const firstStepId = nextNodes[2]?.id ?? nextNodes[1].id;
      updateTask(taskId, (t) => ({
        ...t,
        title: t.title.startsWith("Görev Oturumu") ? promptText.trim().slice(0, 34) : t.title,
        subtitle: promptText.trim().slice(0, 56),
        updatedAt: nowShort(),
        plan: res.plan,
        nodes: nextNodes,
        edges: nextEdges,
        selectedNodeId: firstStepId,
        openTabs: [nextNodes[1].id, ...(nextNodes[2] ? [firstStepId] : [])],
        activeTab: firstStepId,
      }));
      setDrawerCollapsed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Plan oluşturulamadı.");
    } finally {
      setPlanning(false);
    }
  }

  async function runActiveTask(promptOverride?: string) {
    if (!activeTask || runningTaskId) return;
    const taskId = activeTask.id;
    const text = (promptOverride ?? chatInput).trim();
    const explicitPlan =
      !text && activeTask.plan ? activeTask.plan : text && activeTask.plan?.task === text ? activeTask.plan : undefined;

    if (!explicitPlan && !text) {
      setError("Çalıştırmak için Görev Sohbeti alanına bir talimat yazın.");
      return;
    }

    setError(null);
    setRunningTaskId(taskId);
    const tShort = nowShort();

    if (text) {
      setChatInput("");
      updateTask(taskId, (t) => ({
        ...t,
        title: t.title.startsWith("Görev Oturumu") ? text.slice(0, 34) : t.title,
        subtitle: text.slice(0, 56),
        status: "running",
        updatedAt: tShort,
        chatMessages: [
          ...t.chatMessages,
          { sender: "Kullanıcı", role: "user", time: tShort, text },
        ],
      }));
    } else {
      updateTask(taskId, (t) => ({ ...t, status: "running", updatedAt: tShort }));
    }

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await executePlan(
        explicitPlan
          ? { plan: explicitPlan, workspaceDir: workspaceDir.trim() || undefined }
          : {
              task: text,
              workspaceDir: workspaceDir.trim() || undefined,
              presetId: activeTask.presetId || null,
            },
        (ev) => {
          if (ev.type === "plan_ready") {
            const { nextNodes, nextEdges } = buildGraphFromPlan(taskId, ev.plan);
            updateTask(taskId, (t) => ({
              ...t,
              plan: ev.plan,
              nodes: nextNodes,
              edges: nextEdges,
              chatMessages: [
                ...t.chatMessages,
                {
                  sender: "Yönetici Ajan",
                  role: "agent",
                  time: nowShort(),
                  text: ev.plan.reasoning,
                },
              ],
            }));
          } else if (ev.type === "step_start") {
            const nodeId = `${taskId}_step_${ev.stepIndex}`;
            updateTask(taskId, (t) => ({
              ...t,
              selectedNodeId: nodeId,
              openTabs: t.openTabs.includes(nodeId) ? t.openTabs : [...t.openTabs, nodeId],
              nodes: t.nodes.map((n) =>
                n.id === nodeId
                  ? {
                      ...n,
                      status: "running",
                      messages: [
                        ...n.messages,
                        { from: n.name, to: "Canlı Akış", time: nowFull(), type: "output", text: "" },
                      ],
                      steps: [
                        ...n.steps,
                        {
                          name: "Görev Yürütülüyor",
                          tool: `${ev.step.targetType}.${ev.step.targetId}`,
                          duration: "…",
                          status: "running",
                          detail: ev.step.targetLabel,
                        },
                      ],
                    }
                  : n,
              ),
            }));
          } else if (ev.type === "step_delta") {
            const nodeId = `${taskId}_step_${ev.stepIndex}`;
            updateTask(taskId, (t) => ({
              ...t,
              nodes: t.nodes.map((n) => {
                if (n.id !== nodeId) return n;
                const msgs = [...n.messages];
                const last = msgs[msgs.length - 1];
                if (last && last.type === "output") {
                  msgs[msgs.length - 1] = { ...last, text: last.text + ev.text };
                } else {
                  msgs.push({ from: n.name, to: "Çıktı", time: nowFull(), type: "output", text: ev.text });
                }
                return { ...n, messages: msgs };
              }),
            }));
          } else if (ev.type === "step_done") {
            const nodeId = `${taskId}_step_${ev.stepIndex}`;
            const durText = `${(ev.latencyMs / 1000).toFixed(1)}s`;
            updateTask(taskId, (t) => ({
              ...t,
              nodes: t.nodes.map((n) => {
                if (n.id !== nodeId) return n;
                const msgs = [...n.messages];
                const last = msgs[msgs.length - 1];
                if (last && last.type === "output") {
                  msgs[msgs.length - 1] = { ...last, text: ev.output };
                }
                const steps = n.steps.map((s, idx) =>
                  idx === n.steps.length - 1
                    ? { ...s, name: "Görev Tamamlandı", duration: durText, status: "done" as NodeStatus }
                    : s,
                );
                return {
                  ...n,
                  status: "done",
                  duration: durText,
                  messages: msgs,
                  steps,
                  jsonOutput: { ...n.jsonOutput, status: "done", latencyMs: ev.latencyMs },
                };
              }),
            }));
          } else if (ev.type === "step_error") {
            const nodeId = `${taskId}_step_${ev.stepIndex}`;
            const durText = `${(ev.latencyMs / 1000).toFixed(1)}s`;
            updateTask(taskId, (t) => ({
              ...t,
              status: "error",
              nodes: t.nodes.map((n) =>
                n.id === nodeId
                  ? {
                      ...n,
                      status: "error",
                      duration: durText,
                      messages: [
                        ...n.messages,
                        { from: "Sistem", to: n.name, time: nowFull(), type: "output", text: `Hata: ${ev.message}` },
                      ],
                      steps: [
                        ...n.steps,
                        { name: "Hata", tool: "runtime.error", duration: durText, status: "error", detail: ev.message },
                      ],
                    }
                  : n,
              ),
              chatMessages: [
                ...t.chatMessages,
                { sender: "Sistem", role: "agent", time: nowShort(), text: `Adım hatası: ${ev.message}` },
              ],
            }));
          } else if (ev.type === "evaluation_recorded") {
            const nodeId = `${taskId}_step_${ev.stepIndex}`;
            updateTask(taskId, (t) => ({
              ...t,
              nodes: t.nodes.map((n) =>
                n.id === nodeId
                  ? {
                      ...n,
                      evaluation: ev.evaluation,
                      jsonOutput: {
                        ...n.jsonOutput,
                        capabilityScore: ev.profile.score,
                        managerNote: ev.profile.managerNotes,
                      },
                    }
                  : n,
              ),
            }));
            void loadMeta().catch(() => undefined);
          } else if (ev.type === "orchestration_done") {
            updateTask(taskId, (t) => ({
              ...t,
              status: ev.status === "completed" ? "done" : "error",
              updatedAt: nowShort(),
              chatMessages:
                ev.finalOutput
                  ? [
                      ...t.chatMessages,
                      {
                        sender: t.nodes[t.nodes.length - 1]?.name ?? "Yönetici Ajan",
                        role: "agent",
                        time: nowShort(),
                        text: ev.finalOutput,
                      },
                    ]
                  : t.chatMessages,
            }));
          }
        },
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : "Akış çalıştırılamadı.";
        setError(msg);
        updateTask(taskId, (t) => ({
          ...t,
          status: "error",
          nodes: t.nodes.map((n) => (n.status === "running" ? { ...n, status: "error" } : n)),
        }));
      }
    } finally {
      abortRef.current = null;
      setRunningTaskId(null);
      await loadMeta().catch(() => undefined);
    }
  }

  function addAgentFromPalette(preset: (typeof PALETTE_PRESETS)[number]) {
    if (!activeTask) return;
    const newId = `ag_${Date.now().toString(36)}`;
    const lastNode = activeTask.nodes[activeTask.nodes.length - 1];
    const newNode: GridNode = {
      id: newId,
      name: `${preset.name} #${activeTask.nodes.length}`,
      role: preset.role,
      model: readySummary,
      color: preset.color,
      x: lastNode ? Math.min(760, lastNode.x + 220) : 120,
      y: lastNode ? (lastNode.y > 160 ? 50 : 190) : 110,
      status: "idle",
      duration: "—",
      systemPrompt: `${preset.name} olarak üst düğümden gelen görevi yürütür.`,
      messages: [
        { from: "Sistem", to: preset.name, time: nowFull(), type: "thought", text: "Görev gridine eklendi." },
      ],
      steps: [
        { name: "Ajan Oluşturma", tool: "agent.spawn", duration: "0ms", status: "done", detail: "Bağlantı kuruldu." },
      ],
      jsonOutput: { agent: preset.name, role: preset.role },
    };
    updateTask(activeTask.id, (t) => ({
      ...t,
      nodes: [...t.nodes, newNode],
      edges: lastNode ? [...t.edges, { from: lastNode.id, to: newId }] : t.edges,
      selectedNodeId: newId,
      openTabs: t.openTabs.includes(newId) ? t.openTabs : [...t.openTabs, newId],
      activeTab: newId,
    }));
    setDrawerCollapsed(false);
  }

  function updatePlannedStep(stepIndex: number, patch: Partial<PlannedStep>) {
    if (!activeTask || !activeTask.plan) return;
    const taskId = activeTask.id;
    updateTask(taskId, (t) => {
      if (!t.plan) return t;
      const nextPlan: OrchestratorPlan = {
        ...t.plan,
        decidedBy: "user_override",
        steps: t.plan.steps.map((s, i) => (i === stepIndex ? { ...s, ...patch } : s)),
      };
      const step = nextPlan.steps[stepIndex];
      return {
        ...t,
        plan: nextPlan,
        nodes: t.nodes.map((n) =>
          n.stepIndex === stepIndex
            ? {
                ...n,
                model: step.targetLabel,
                role: step.targetType === "cli" ? "Oturumlu CLI" : step.targetType === "agent" ? "Ajan" : "Model",
                jsonOutput: {
                  ...n.jsonOutput,
                  targetType: step.targetType,
                  targetId: step.targetId,
                  model: step.model,
                  overriddenByUser: true,
                },
              }
            : n,
        ),
      };
    });
  }

  function changePlannedTargetType(stepIndex: number, targetType: StepTargetType) {
    const readyCli = readyCliTools[0] ?? cliTools[0];
    const firstModel = modelOptions[0];
    const firstAgent = agents[0];
    if (targetType === "cli" && readyCli) {
      const m = readyCli.models?.[0] ?? null;
      updatePlannedStep(stepIndex, {
        targetType: "cli",
        targetId: readyCli.id,
        providerId: null,
        model: m,
        targetLabel: m ? `${readyCli.name} · ${m}` : readyCli.name,
      });
    } else if (targetType === "agent" && firstAgent) {
      updatePlannedStep(stepIndex, {
        targetType: "agent",
        targetId: firstAgent.id,
        providerId: firstAgent.providerId ?? firstModel?.providerId ?? null,
        model: firstAgent.model ?? firstModel?.model ?? null,
        targetLabel: `${firstAgent.name} · ${firstAgent.model ?? firstModel?.model ?? ""}`,
      });
    } else if (targetType === "model" && firstModel) {
      updatePlannedStep(stepIndex, {
        targetType: "model",
        targetId: firstModel.providerId,
        providerId: firstModel.providerId,
        model: firstModel.model,
        targetLabel: firstModel.label,
      });
    }
  }

  // Drag-to-resize bottom drawer
  function handleResizePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsResizing(true);
    setDrawerCollapsed(false);

    const onMove = (ev: PointerEvent) => {
      const rect = workspaceRef.current?.getBoundingClientRect();
      if (!rect) return;
      const maxH = Math.max(220, Math.floor(rect.height - 150));
      const nextH = Math.min(maxH, Math.max(110, Math.round(rect.bottom - ev.clientY)));
      setDrawerHeight(nextH);
      lastExpandedHeightRef.current = nextH;
    };

    const onUp = () => {
      setIsResizing(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function snapDrawer(px: number) {
    const rect = workspaceRef.current?.getBoundingClientRect();
    const maxH = rect ? Math.max(220, Math.floor(rect.height - 150)) : 520;
    const clamped = Math.min(maxH, Math.max(120, px));
    setDrawerCollapsed(false);
    setDrawerHeight(clamped);
    lastExpandedHeightRef.current = clamped;
  }

  function toggleCollapseDrawer() {
    if (drawerCollapsed) {
      setDrawerCollapsed(false);
      setDrawerHeight(lastExpandedHeightRef.current || 290);
    } else {
      lastExpandedHeightRef.current = drawerHeight;
      setDrawerCollapsed(true);
    }
  }

  // Node drag on 10px snap grid
  function startNodeDrag(e: React.PointerEvent, nodeId: string) {
    if (e.button !== 0 || !activeTask) return;
    const taskId = activeTask.id;
    const node = activeTask.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = node.x;
    const origY = node.y;
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
      const nx = Math.max(12, Math.round((origX + dx) / 10) * 10);
      const ny = Math.max(12, Math.round((origY + dy) / 10) * 10);
      updateTask(taskId, (t) => ({
        ...t,
        nodes: t.nodes.map((n) => (n.id === nodeId ? { ...n, x: nx, y: ny } : n)),
      }));
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (!moved) {
        updateTask(taskId, (t) => ({
          ...t,
          selectedNodeId: nodeId,
          openTabs: t.openTabs.includes(nodeId) ? t.openTabs : [...t.openTabs, nodeId],
          activeTab: nodeId,
        }));
        setDrawerCollapsed(false);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  async function handleRateNode(nodeId: string, evalId: string, rating: 1 | -1) {
    if (!activeTask) return;
    try {
      await rateEvaluation(evalId, rating);
      updateTask(activeTask.id, (t) => ({
        ...t,
        nodes: t.nodes.map((n) => (n.id === nodeId ? { ...n, rating } : n)),
      }));
      await loadMeta();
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
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Profil güncellenemedi.");
    }
  }

  const filteredTasks = tasks.filter(
    (t) =>
      t.title.toLowerCase().includes(searchQuery.toLowerCase().trim()) ||
      t.subtitle.toLowerCase().includes(searchQuery.toLowerCase().trim()),
  );
  const activeCount = tasks.filter((t) => t.status === "running").length;
  const activeNode =
    activeTask && activeTask.activeTab !== "chat"
      ? activeTask.nodes.find((n) => n.id === activeTask.activeTab) ?? null
      : null;
  const activeStep =
    activeNode?.stepIndex !== undefined && activeTask?.plan
      ? activeTask.plan.steps[activeNode.stepIndex] ?? null
      : null;

  return (
    <div className={isResizing ? "studio-root is-resizing" : "studio-root"}>
      {/* TOP GLOBAL BAR */}
      <header className="studio-topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="icon-btn"
            title="Görev Panelini Aç/Kapat"
            onClick={() => setSidebarOpen((v) => !v)}
          >
            ☰
          </button>
          <div className="studio-logo">AG</div>
          <div className="topbar-crumb">
            <span className="topbar-crumb-title">AgentGrid Studio</span>
            <span className="topbar-crumb-sep">/</span>
            <span className="topbar-crumb-task">
              {secondaryView ? secondaryView.toUpperCase() : activeTask?.title}
            </span>
          </div>
        </div>

        <div className="topbar-right">
          <div className="topbar-metrics">
            <span>{activeTask?.nodes.length ?? 0} ajan</span>
            <span>•</span>
            <span>{readySummary}</span>
          </div>
          {secondaryView ? (
            <button
              type="button"
              className="studio-btn primary"
              onClick={() => onChangeSecondaryView(null)}
            >
              ← Stüdyoya Dön
            </button>
          ) : (
            <>
              <select
                className="studio-select"
                value={activeTask?.presetId ?? "builtin-preset-auto"}
                disabled={Boolean(runningTaskId)}
                title="Yönlendirme Preset'i"
                onChange={(e) =>
                  activeTask &&
                  updateTask(activeTask.id, (t) => ({ ...t, presetId: e.target.value }))
                }
              >
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={paletteOpen ? "studio-btn active" : "studio-btn"}
                onClick={() => setPaletteOpen((v) => !v)}
              >
                + Ajan Paleti
              </button>
              {runningTaskId ? (
                <button
                  type="button"
                  className="studio-btn"
                  onClick={() => abortRef.current?.abort()}
                >
                  ■ Durdur
                </button>
              ) : (
                <button
                  type="button"
                  className="studio-btn primary"
                  disabled={planning}
                  onClick={() => void runActiveTask()}
                >
                  ▶ Akışı Çalıştır
                </button>
              )}
            </>
          )}
        </div>
      </header>

      {/* MAIN BODY */}
      <div className="studio-body">
        {/* LEFT TASKS / CHATS SIDEBAR */}
        {sidebarOpen && (
          <aside className="tasks-sidebar">
            <div className="sidebar-top">
              <button
                type="button"
                className="studio-btn primary new-task-btn"
                onClick={handleCreateTask}
              >
                + Yeni Görev / Sohbet
              </button>
              <input
                className="task-search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Görev veya sohbet ara..."
              />
            </div>

            <div className="task-list">
              {filteredTasks.map((t) => {
                const isActive = !secondaryView && t.id === activeTask?.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={isActive ? "task-item active" : "task-item"}
                    onClick={() => {
                      setActiveTaskId(t.id);
                      onChangeSecondaryView(null);
                    }}
                  >
                    <div className="task-item-top">
                      <div className="task-item-title-wrap">
                        <span className={`status-dot ${t.status}`} title={statusLabel(t.status)} />
                        <span className="task-item-title">{t.title}</span>
                      </div>
                      <span className="task-item-time">{t.updatedAt}</span>
                    </div>
                    <p className="task-item-sub">{t.subtitle}</p>
                    <div className="task-item-meta">
                      <span>
                        {t.nodes.length} ajan • {t.chatMessages.length} mesaj
                      </span>
                      <span className="pill-tag">{statusLabel(t.status)}</span>
                    </div>
                  </button>
                );
              })}
              {filteredTasks.length === 0 && (
                <div className="small muted" style={{ textAlign: "center", padding: 14 }}>
                  Eşleşen görev bulunamadı.
                </div>
              )}
            </div>

            <div className="sidebar-nav-strip">
              <button
                type="button"
                className={secondaryView === "memory" ? "sidebar-mini-btn active" : "sidebar-mini-btn"}
                onClick={() => {
                  onChangeSecondaryView(secondaryView === "memory" ? null : "memory");
                  void loadMeta().catch(() => undefined);
                }}
              >
                Yetenek ({profiles.length})
              </button>
              <button
                type="button"
                className={secondaryView === "cli-tools" ? "sidebar-mini-btn active" : "sidebar-mini-btn"}
                onClick={() => onChangeSecondaryView(secondaryView === "cli-tools" ? null : "cli-tools")}
              >
                CLI ({readyCliTools.length})
              </button>
              <button
                type="button"
                className={secondaryView === "agents" ? "sidebar-mini-btn active" : "sidebar-mini-btn"}
                onClick={() => onChangeSecondaryView(secondaryView === "agents" ? null : "agents")}
              >
                Ajanlar
              </button>
              <button
                type="button"
                className={secondaryView === "providers" ? "sidebar-mini-btn active" : "sidebar-mini-btn"}
                onClick={() => onChangeSecondaryView(secondaryView === "providers" ? null : "providers")}
              >
                Sağlayıcılar
              </button>
              <button
                type="button"
                className={secondaryView === "workflows" ? "sidebar-mini-btn active" : "sidebar-mini-btn"}
                onClick={() => onChangeSecondaryView(secondaryView === "workflows" ? null : "workflows")}
              >
                İş Akışları
              </button>
              <button
                type="button"
                className={secondaryView === "compare" ? "sidebar-mini-btn active" : "sidebar-mini-btn"}
                onClick={() => onChangeSecondaryView(secondaryView === "compare" ? null : "compare")}
              >
                Karşılaştır
              </button>
            </div>

            <div className="sidebar-footer">
              <span>
                {tasks.length} görev ({activeCount} aktif)
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span className={`status-dot ${backendHealthy ? "done" : "error"}`} />
                <span>{backendHealthy ? "Motor Hazır" : "Bağlanıyor"}</span>
              </span>
            </div>
          </aside>
        )}

        {/* RIGHT WORKSPACE */}
        {secondaryView === "memory" ? (
          <div className="secondary-panel-wrap">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 16 }}>Yetenek &amp; Performans Belleği</h2>
                <p className="small muted" style={{ margin: "4px 0 0" }}>
                  Yönetici ajanların zamanla ölçüp güncellediği kanal/ajan/model başarı profilleri.
                </p>
              </div>
              <button type="button" className="studio-btn" onClick={() => onChangeSecondaryView(null)}>
                ← Tuvale Dön
              </button>
            </div>

            {profiles.length === 0 ? (
              <p className="small muted">Henüz kayıtlı profil yok. Bir görev çalıştırdığınızda otomatik oluşur.</p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {profiles.map((profile) => {
                  const editing = editingProfileId === profile.id;
                  return (
                    <div key={profile.id} className="step-row-card">
                      <div style={{ flex: 1 }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          <strong>{profile.label}</strong>
                          <span className="pill-tag">{domainLabels[profile.domain] ?? profile.domain}</span>
                          <span className="status-pill ready">Skor: {Math.round(profile.score * 100)}%</span>
                        </div>
                        <div className="small muted" style={{ marginTop: 4 }}>
                          Başarılı: {profile.successCount} · Hata: {profile.failureCount} · Ort. süre:{" "}
                          {(profile.avgLatencyMs / 1000).toFixed(1)}s · 👍 {profile.userThumbsUp} / 👎{" "}
                          {profile.userThumbsDown}
                        </div>
                        {editing ? (
                          <div className="override-box" style={{ marginTop: 8 }}>
                            <input
                              className="studio-select"
                              style={{ width: 90 }}
                              value={scoreDraft}
                              onChange={(e) => setScoreDraft(e.target.value)}
                            />
                            <input
                              className="chat-composer-input"
                              value={noteDraft}
                              onChange={(e) => setNoteDraft(e.target.value)}
                              placeholder="Yönetici gözlem notu"
                            />
                            <button
                              type="button"
                              className="studio-btn primary"
                              onClick={() => void saveProfileEdit(profile)}
                            >
                              Kaydet
                            </button>
                            <button
                              type="button"
                              className="studio-btn"
                              onClick={() => setEditingProfileId(null)}
                            >
                              İptal
                            </button>
                          </div>
                        ) : (
                          profile.managerNotes && (
                            <div className="small" style={{ marginTop: 4, color: "#cbd5e1" }}>
                              Not: {profile.managerNotes}
                            </div>
                          )
                        )}
                      </div>
                      {!editing && (
                        <button
                          type="button"
                          className="studio-btn"
                          onClick={() => {
                            setEditingProfileId(profile.id);
                            setNoteDraft(profile.managerNotes);
                            setScoreDraft(String(profile.score));
                          }}
                        >
                          Düzenle
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : secondaryView ? (
          <div className="secondary-panel-wrap">{renderSecondaryPanel()}</div>
        ) : (
          <div ref={workspaceRef} className="main-workspace">
            {/* TOP: CANVAS AREA */}
            <div className="canvas-area">
              {paletteOpen && (
                <div className="node-palette">
                  <div className="palette-head">
                    <span>Ajan Ekle</span>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setPaletteOpen(false)}
                    >
                      ×
                    </button>
                  </div>
                  {PALETTE_PRESETS.map((p) => (
                    <button
                      key={p.name}
                      type="button"
                      className="palette-btn"
                      onClick={() => addAgentFromPalette(p)}
                    >
                      <span className="node-color-dot" style={{ background: p.color }} />
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 600 }}>{p.name}</div>
                        <div style={{ fontSize: 11, color: "#8b9bb4" }}>{p.role}</div>
                      </div>
                    </button>
                  ))}
                  <div className="palette-tip">
                    Düğümleri sürükleyerek konumlandırın, tıklayarak alt sekmede açın.
                  </div>
                </div>
              )}

              <div className="dot-grid-scroll">
                <div className="grid-canvas-inner">
                  <svg className="edges-svg">
                    {(activeTask?.edges ?? []).map((edge, idx) => {
                      const src = activeTask?.nodes.find((n) => n.id === edge.from);
                      const dst = activeTask?.nodes.find((n) => n.id === edge.to);
                      if (!src || !dst) return null;
                      const x1 = src.x + NODE_W;
                      const y1 = src.y + NODE_H / 2;
                      const x2 = dst.x;
                      const y2 = dst.y + NODE_H / 2;
                      const cp = Math.max(45, Math.abs(x2 - x1) * 0.45);
                      const d = `M ${x1} ${y1} C ${x1 + cp} ${y1}, ${x2 - cp} ${y2}, ${x2} ${y2}`;
                      const flowing = src.status === "running" || dst.status === "running";
                      const stroke = flowing ? "#3b82f6" : "rgba(148, 163, 184, 0.44)";
                      return (
                        <g key={`${edge.from}-${edge.to}-${idx}`}>
                          <path
                            d={d}
                            fill="none"
                            stroke={stroke}
                            strokeWidth={flowing ? 2.5 : 2}
                            className={flowing ? "edge-active" : undefined}
                          />
                          <circle cx={x1} cy={y1} r={3.5} fill="#141b29" stroke={stroke} strokeWidth={2} />
                          <circle
                            cx={x2}
                            cy={y2}
                            r={3.5}
                            fill={flowing ? "#3b82f6" : "#141b29"}
                            stroke={stroke}
                            strokeWidth={2}
                          />
                        </g>
                      );
                    })}
                  </svg>

                  {(activeTask?.nodes ?? []).map((node) => {
                    const isSelected = activeTask?.selectedNodeId === node.id;
                    const isOpen = activeTask?.openTabs.includes(node.id);
                    return (
                      <div
                        key={node.id}
                        className={`node-card ${isSelected ? "selected" : ""} ${
                          node.status === "running" ? "running" : ""
                        }`}
                        style={{ left: node.x, top: node.y }}
                        onPointerDown={(e) => startNodeDrag(e, node.id)}
                      >
                        <div className="node-head">
                          <div className="node-title-wrap">
                            <span className="node-color-dot" style={{ background: node.color }} />
                            <span className="node-name">{node.name}</span>
                          </div>
                          <span className={`status-dot ${node.status}`} title={statusLabel(node.status)} />
                        </div>
                        <div className="node-mid">
                          <span>{node.role}</span>
                          <span className="node-duration">{node.duration}</span>
                        </div>
                        <div className="node-foot">
                          <span className="node-model" title={node.model}>
                            {node.model}
                          </span>
                          <span className={isOpen ? "node-open-hint open" : "node-open-hint"}>
                            {isOpen ? "Açık" : "Sekme →"}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="canvas-hint-pill">
                  <strong style={{ color: "#e6edf3" }}>{activeTask?.title}</strong>
                  <span style={{ opacity: 0.4 }}>|</span>
                  <span>
                    {error ? `Hata: ${error}` : "Alt paneli kenarından sürükleyerek boyutlandırın"}
                  </span>
                </div>
              </div>
            </div>

            {/* DRAGGABLE RESIZE HANDLE */}
            <div
              className={isResizing ? "resize-handle resizing" : "resize-handle"}
              title="Alt panel yüksekliğini ayarlamak için yukarı/aşağı sürükleyin (çift tıkla: varsayılan)"
              onPointerDown={handleResizePointerDown}
              onDoubleClick={() => snapDrawer(290)}
            >
              <div className="resize-pill" />
            </div>

            {/* BOTTOM RESIZABLE TABBED DRAWER */}
            <section
              className="bottom-drawer"
              style={{ height: drawerCollapsed ? 38 : drawerHeight }}
            >
              <div className="drawer-tabbar">
                <div className="drawer-tabs">
                  <button
                    type="button"
                    className={activeTask?.activeTab === "chat" ? "drawer-tab active" : "drawer-tab"}
                    onClick={() => {
                      if (!activeTask) return;
                      updateTask(activeTask.id, (t) => ({ ...t, activeTab: "chat" }));
                      setDrawerCollapsed(false);
                    }}
                  >
                    💬 Görev Sohbeti ({activeTask?.chatMessages.length ?? 0})
                  </button>

                  {(activeTask?.openTabs ?? []).map((id) => {
                    const node = activeTask?.nodes.find((n) => n.id === id);
                    if (!node || !activeTask) return null;
                    return (
                      <div
                        key={id}
                        className={activeTask.activeTab === id ? "drawer-tab active" : "drawer-tab"}
                        onClick={() => {
                          updateTask(activeTask.id, (t) => ({
                            ...t,
                            activeTab: id,
                            selectedNodeId: id,
                          }));
                          setDrawerCollapsed(false);
                        }}
                      >
                        <span className={`status-dot ${node.status}`} />
                        <span>{node.name}</span>
                        <button
                          type="button"
                          className="tab-close"
                          title="Sekmeyi Kapat"
                          onClick={(e) => {
                            e.stopPropagation();
                            updateTask(activeTask.id, (t) => {
                              const nextTabs = t.openTabs.filter((x) => x !== id);
                              return {
                                ...t,
                                openTabs: nextTabs,
                                activeTab:
                                  t.activeTab === id
                                    ? nextTabs[nextTabs.length - 1] ?? "chat"
                                    : t.activeTab,
                              };
                            });
                          }}
                        >
                          ×
                        </button>
                      </div>
                    );
                  })}
                </div>

                <div className="drawer-size-controls">
                  <button type="button" className="snap-btn" title="Küçük" onClick={() => snapDrawer(180)}>
                    S
                  </button>
                  <button type="button" className="snap-btn" title="Orta" onClick={() => snapDrawer(300)}>
                    M
                  </button>
                  <button type="button" className="snap-btn" title="Büyük" onClick={() => snapDrawer(480)}>
                    L
                  </button>
                  <button
                    type="button"
                    className="snap-btn"
                    title="Daralt / Genişlet"
                    onClick={toggleCollapseDrawer}
                  >
                    {drawerCollapsed ? "▲" : "▼"}
                  </button>
                </div>
              </div>

              {!drawerCollapsed && activeTask && (
                activeTask.activeTab === "chat" ? (
                  <>
                    <div className="task-chat-messages">
                      {activeTask.chatMessages.map((m, idx) => (
                        <div key={idx} className={`chat-row ${m.role}`}>
                          <div className={`chat-bubble ${m.role}`}>
                            <div className="chat-bubble-meta">
                              <strong>{m.sender}</strong>
                              <span>{m.time}</span>
                            </div>
                            <div style={{ whiteSpace: "pre-wrap" }}>{m.text}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                    <form
                      className="chat-composer-bar"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void runActiveTask();
                      }}
                    >
                      <input
                        className="chat-composer-input"
                        value={chatInput}
                        onChange={(e) => setChatInput(e.target.value)}
                        placeholder="Bu görevdeki ajanlara yeni talimat yazın..."
                        disabled={Boolean(runningTaskId)}
                      />
                      <input
                        className="studio-select"
                        style={{ width: 170 }}
                        value={workspaceDir}
                        onChange={(e) => onWorkspaceChange(e.target.value)}
                        title="Çalışma klasörü"
                        disabled={Boolean(runningTaskId)}
                      />
                      <button
                        type="button"
                        className="studio-btn"
                        disabled={!chatInput.trim() || planning || Boolean(runningTaskId)}
                        onClick={() => void planActiveTask(chatInput)}
                      >
                        {planning ? "Planlanıyor…" : "Planla"}
                      </button>
                      <button
                        type="submit"
                        className="studio-btn primary"
                        disabled={(!chatInput.trim() && !activeTask.plan) || Boolean(runningTaskId)}
                      >
                        Gönder &amp; Çalıştır
                      </button>
                    </form>
                  </>
                ) : activeNode ? (
                  <>
                    <div className="inspector-subbar">
                      <div className="node-title-wrap">
                        <span className="node-color-dot" style={{ background: activeNode.color }} />
                        <strong className="small">{activeNode.name}</strong>
                        <span className="small muted">• {activeNode.model}</span>
                        <span className={`status-dot ${activeNode.status}`} />
                        <span className="small muted">{statusLabel(activeNode.status)}</span>
                      </div>
                      <div className="subtab-group">
                        {(["messages", "steps", "json"] as const).map((sub) => (
                          <button
                            key={sub}
                            type="button"
                            className={activeTask.detailSubTab === sub ? "subtab-btn active" : "subtab-btn"}
                            onClick={() =>
                              updateTask(activeTask.id, (t) => ({ ...t, detailSubTab: sub }))
                            }
                          >
                            {sub === "messages"
                              ? `Mesajlar (${activeNode.messages.length})`
                              : sub === "steps"
                                ? `İşlemler (${activeNode.steps.length})`
                                : "JSON"}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="inspector-body">
                      {activeTask.detailSubTab === "messages" ? (
                        <>
                          {activeStep && activeNode.stepIndex !== undefined && (
                            <div className="override-box">
                              <span className="small muted">
                                <strong>Müdahale Et:</strong>
                              </span>
                              <select
                                className="studio-select"
                                value={activeStep.targetType}
                                disabled={Boolean(runningTaskId)}
                                onChange={(e) =>
                                  changePlannedTargetType(
                                    activeNode.stepIndex!,
                                    e.target.value as StepTargetType,
                                  )
                                }
                              >
                                <option value="cli" disabled={readyCliTools.length === 0}>
                                  Oturumlu CLI
                                </option>
                                <option value="agent" disabled={modelOptions.length === 0}>
                                  Ajan
                                </option>
                                <option value="model" disabled={modelOptions.length === 0}>
                                  Doğrudan Model
                                </option>
                              </select>
                              {activeStep.targetType === "cli" && (() => {
                                const tool = cliTools.find((t) => t.id === activeStep.targetId);
                                return (
                                  <>
                                    <select
                                      className="studio-select"
                                      value={activeStep.targetId}
                                      disabled={Boolean(runningTaskId)}
                                      onChange={(e) => {
                                        const nextTool = cliTools.find((t) => t.id === e.target.value);
                                        const m = nextTool?.models?.[0] ?? null;
                                        updatePlannedStep(activeNode.stepIndex!, {
                                          targetId: e.target.value,
                                          model: m,
                                          targetLabel: m
                                            ? `${nextTool?.name ?? e.target.value} · ${m}`
                                            : nextTool?.name ?? e.target.value,
                                        });
                                      }}
                                    >
                                      {readyCliTools.map((t) => (
                                        <option key={t.id} value={t.id}>
                                          {t.name}
                                        </option>
                                      ))}
                                    </select>
                                    {tool?.models && tool.models.length > 0 && (
                                      <select
                                        className="studio-select"
                                        value={activeStep.model ?? ""}
                                        disabled={Boolean(runningTaskId)}
                                        onChange={(e) =>
                                          updatePlannedStep(activeNode.stepIndex!, {
                                            model: e.target.value,
                                            targetLabel: `${tool.name} · ${e.target.value}`,
                                          })
                                        }
                                      >
                                        {tool.models.map((m) => (
                                          <option key={m} value={m}>
                                            {m}
                                          </option>
                                        ))}
                                      </select>
                                    )}
                                  </>
                                );
                              })()}
                              {activeStep.targetType === "agent" && (
                                <select
                                  className="studio-select"
                                  value={activeStep.targetId}
                                  disabled={Boolean(runningTaskId)}
                                  onChange={(e) => {
                                    const ag = agents.find((a) => a.id === e.target.value);
                                    updatePlannedStep(activeNode.stepIndex!, {
                                      targetId: e.target.value,
                                      targetLabel: `${ag?.name ?? e.target.value} · ${activeStep.model ?? ""}`,
                                    });
                                  }}
                                >
                                  {agents.map((a) => (
                                    <option key={a.id} value={a.id}>
                                      {a.name} · {a.role}
                                    </option>
                                  ))}
                                </select>
                              )}
                              {activeStep.targetType === "model" && (
                                <select
                                  className="studio-select"
                                  value={
                                    activeStep.providerId && activeStep.model
                                      ? `${activeStep.providerId}|${activeStep.model}`
                                      : ""
                                  }
                                  disabled={Boolean(runningTaskId)}
                                  onChange={(e) => {
                                    const opt = modelOptions.find((o) => o.key === e.target.value);
                                    if (opt) {
                                      updatePlannedStep(activeNode.stepIndex!, {
                                        targetId: opt.providerId,
                                        providerId: opt.providerId,
                                        model: opt.model,
                                        targetLabel: opt.label,
                                      });
                                    }
                                  }}
                                >
                                  {modelOptions.map((o) => (
                                    <option key={o.key} value={o.key}>
                                      {o.label}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>
                          )}

                          <div className="step-row-card" style={{ flexDirection: "column", gap: 4 }}>
                            <span className="small muted" style={{ fontWeight: 600 }}>
                              Sistem Talimatı
                            </span>
                            <span className="small">{activeNode.systemPrompt}</span>
                          </div>

                          {activeNode.messages.map((m, idx) => (
                            <div key={idx} className={`msg-card ${m.type}`}>
                              <div className="msg-meta">
                                <span>
                                  <strong>{m.from}</strong> → <strong>{m.to}</strong>
                                </span>
                                <span className="muted">
                                  {m.type === "thought"
                                    ? "İç Düşünce"
                                    : m.type === "handoff"
                                      ? "Ajan Devri"
                                      : m.type === "input"
                                        ? "Gelen"
                                        : "Çıktı"}{" "}
                                  · {m.time}
                                </span>
                              </div>
                              <p className="msg-text">{m.text || "…"}</p>
                            </div>
                          ))}

                          {activeNode.evaluation && (
                            <div className="row-actions">
                              <span className="small muted">Yetenek belleği geri bildirimi:</span>
                              <button
                                type="button"
                                className={
                                  activeNode.rating === 1 ? "studio-btn primary" : "studio-btn"
                                }
                                onClick={() =>
                                  void handleRateNode(activeNode.id, activeNode.evaluation!.id, 1)
                                }
                              >
                                👍 İyi
                              </button>
                              <button
                                type="button"
                                className={
                                  activeNode.rating === -1 ? "studio-btn primary" : "studio-btn"
                                }
                                onClick={() =>
                                  void handleRateNode(activeNode.id, activeNode.evaluation!.id, -1)
                                }
                              >
                                👎 Zayıf
                              </button>
                            </div>
                          )}
                        </>
                      ) : activeTask.detailSubTab === "steps" ? (
                        activeNode.steps.length > 0 ? (
                          activeNode.steps.map((s, idx) => (
                            <div key={idx} className="step-row-card">
                              <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                                <span className="step-index-pill">{idx + 1}</span>
                                <div>
                                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                    <strong className="small">{s.name}</strong>
                                    <code className="pill-tag">{s.tool}</code>
                                  </div>
                                  <div className="small muted" style={{ marginTop: 3 }}>
                                    {s.detail}
                                  </div>
                                </div>
                              </div>
                              <span
                                className="small"
                                style={{ color: s.status === "error" ? "#f87171" : "#4ade80" }}
                              >
                                {s.duration}
                              </span>
                            </div>
                          ))
                        ) : (
                          <div className="small muted" style={{ textAlign: "center", padding: 16 }}>
                            Bu ajan için henüz işlem adımı kaydedilmedi.
                          </div>
                        )
                      ) : (
                        <pre className="json-box">
                          {JSON.stringify(activeNode.jsonOutput, null, 2)}
                        </pre>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="inspector-body" style={{ alignItems: "center", justifyContent: "center" }}>
                    <span className="small muted">İncelemek için griddeki bir ajana tıklayın.</span>
                  </div>
                )
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
