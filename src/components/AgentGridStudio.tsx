import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  cancelOrchestrationRun,
  cancelOrchestrationStep,
  createProject,
  createProjectDecision,
  deleteProject,
  deleteProjectDecision,
  executePlan,
  exportStudioTaskMarkdown,
  fetchCapabilities,
  fetchPresets,
  fetchProjectDecisions,
  fetchProjects,
  interveneOrchestration,
  planTask,
  rateEvaluation,
  runSingleNode,
  updateCapability,
  updateProject,
  type Agent,
  type CapabilityProfile,
  type CliToolStatus,
  type ModelChoice,
  type OrchestrationEvent,
  type OrchestratorPlan,
  type OrchestratorPreset,
  type OrchestratorSettings,
  type PlannedStep,
  type PriorStepContext,
  type Project,
  type ProjectDecision,
  type RagSource,
  type StepTargetType,
  type TaskDomain,
  type TaskEvaluation,
} from "../api";
import { WorkspacePicker } from "./WorkspacePicker";
import { NotificationCenter } from "./NotificationCenter";
import { QuickTaskModal } from "./QuickTaskModal";
import { isTauriRuntime } from "../workspace";
import "../agent-grid.css";

type ChoiceOption = ModelChoice & { key: string; label: string };
export type SecondaryView =
  | null
  | "memory"
  | "agents"
  | "providers"
  | "cli-tools"
  | "compare"
  | "workflows"
  | "rag"
  | "assistant"
  | "security";

type Props = {
  agents: Agent[];
  cliTools: CliToolStatus[];
  modelOptions: ChoiceOption[];
  orchestratorSettings: OrchestratorSettings;
  workspaceDir: string;
  onWorkspaceChange: (dir: string) => void;
  backendHealthy: boolean;
  secondaryView: SecondaryView;
  onChangeSecondaryView: (view: SecondaryView) => void;
  renderSecondaryPanel: () => React.ReactNode;
};

type NodeStatus = "idle" | "waiting" | "running" | "done" | "stopped" | "error";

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
  agentId?: string;
  isManual?: boolean;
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
  sources?: RagSource[];
};

type StudioTask = {
  id: string;
  projectId?: string | null;
  title: string;
  subtitle: string;
  status: NodeStatus;
  updatedAt: string;
  presetId: string;
  orchestratorModelKey: string;
  plan: OrchestratorPlan | null;
  selectedNodeId: string;
  openTabs: string[];
  activeTab: string; // nodeId
  detailSubTab: "messages" | "details" | "steps" | "json";
  chatMessages: TaskChatMsg[];
  nodes: GridNode[];
  edges: GridEdge[];
};

const STORAGE_KEY = "agentgrid_studio_tasks_v1";
const NODE_W = 244;
const NODE_H = 146;

const PROJECT_COLORS = ["#3b82f6", "#10b981", "#f59e0b", "#ec4899", "#8b5cf6", "#06b6d4"];
const AGENT_PALETTE_COLORS = ["#3b82f6", "#f59e0b", "#10b981", "#ec4899", "#8b5cf6", "#06b6d4"];
const QUICK_PROMPTS = [
  "Projeyi analiz et ve mimari özet çıkar",
  "Mevcut kodda olası hataları bul ve test önerileri hazırla",
  "Performans ve kullanıcı deneyimi iyileştirme planı oluştur",
];

type ToastItem = {
  id: number;
  type: "info" | "success" | "error";
  text: string;
};

type StudioDialog =
  | { kind: "rename-session"; taskId: string; value: string }
  | { kind: "delete-session"; taskId: string; title: string }
  | { kind: "delete-project"; projectId: string; name: string };

function colorForAgent(agentId: string, index: number): string {
  if (agentId === "builtin-yonetici") return "#3b82f6";
  if (agentId === "builtin-kodcu") return "#f59e0b";
  if (agentId === "builtin-testci") return "#10b981";
  if (agentId === "builtin-denetci") return "#ec4899";
  if (agentId === "builtin-planlayici") return "#8b5cf6";
  return AGENT_PALETTE_COLORS[index % AGENT_PALETTE_COLORS.length];
}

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
  if (s === "waiting") return "Alt ajan bekleniyor";
  if (s === "done") return "Tamamlandı";
  if (s === "stopped") return "Durduruldu";
  if (s === "error") return "Hata";
  return "Bekliyor";
}

function isChatTrigger(node: GridNode): boolean {
  return node.role === "Tetikleyici" || node.name === "Sohbet Girişi";
}

function isManagerNode(node: GridNode): boolean {
  return node.role === "Otonom Yönlendirici" || node.role === "Planlayıcı" || node.name === "Yönetici Ajan";
}

function getNodePreview(node: GridNode): string {
  const lastMsg = [...node.messages].reverse().find((m) => m.text && m.text.trim().length > 0);
  if (lastMsg) {
    return lastMsg.text.replace(/\s+/g, " ").trim();
  }
  if (node.systemPrompt?.trim()) {
    return node.systemPrompt.replace(/\s+/g, " ").trim();
  }
  return "Henüz çıktı veya talimat yok.";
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
    orchestratorModelKey: "auto",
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
        x: 330,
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
          orchestratorModelKey: t.orchestratorModelKey || "auto",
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

function managerRequestFromKey(key: string | undefined) {
  if (!key || key === "auto") {
    return { managerMode: "auto" as const };
  }
  const separator = key.indexOf("|");
  if (separator <= 0) {
    return { managerMode: "auto" as const };
  }
  return {
    managerMode: "explicit" as const,
    managerProviderId: key.slice(0, separator),
    managerModel: key.slice(separator + 1),
  };
}

function resolveAutoManagerLabel(
  settings: OrchestratorSettings,
  modelOptions: ChoiceOption[],
): string {
  const saved = modelOptions.find(
    (option) => option.providerId === settings.providerId && option.model === settings.model,
  );
  if (saved) return saved.label;
  return modelOptions[0]?.label ?? "model yok";
}

export function AgentGridStudio({
  agents,
  cliTools,
  modelOptions,
  orchestratorSettings,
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

  // Resizable bottom drawer & right chat panel state
  const [drawerHeight, setDrawerHeight] = useState(290);
  const [drawerCollapsed, setDrawerCollapsed] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const lastExpandedHeightRef = useRef(290);
  const workspaceRef = useRef<HTMLDivElement | null>(null);

  const [chatPanelWidth, setChatPanelWidth] = useState(390);
  const [isResizingChat, setIsResizingChat] = useState(false);
  const canvasScrollRef = useRef<HTMLDivElement | null>(null);
  const [isPanningCanvas, setIsPanningCanvas] = useState(false);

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
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Memory profile editing
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [scoreDraft, setScoreDraft] = useState("0.75");
  const [sessionMenu, setSessionMenu] = useState<{ x: number; y: number; taskId: string } | null>(null);
  const [nodeMenu, setNodeMenu] = useState<{ x: number; y: number; nodeId: string } | null>(null);
  const [projectMenu, setProjectMenu] = useState<{ x: number; y: number; projectId: string } | null>(null);

  // Dedicated Görev Sohbeti panel, node linking, single-node run & projects
  const [showChatPanel, setShowChatPanel] = useState(true);
  const [quickTaskOpen, setQuickTaskOpen] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQuickTaskOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const viewMap: Record<string, SecondaryView> = {
          "1": null,
          "2": "assistant",
          "3": "rag",
          "4": "workflows",
          "5": "security",
        };
        if (e.key in viewMap) {
          e.preventDefault();
          onChangeSecondaryView(viewMap[e.key]);
        }
      }
      if (e.key === "Escape" && quickTaskOpen) {
        setQuickTaskOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onChangeSecondaryView, quickTaskOpen]);

  async function handleExportActiveTask() {
    if (!activeTask) return;
    try {
      const res = await exportStudioTaskMarkdown({
        title: activeTask.title,
        workspaceDir,
        messages: activeTask.chatMessages.map((m) => ({
          sender: m.sender,
          time: m.time,
          text: m.text,
        })),
        nodes: activeTask.nodes.map((n) => ({
          name: n.name,
          role: n.role,
          status: n.status,
          output: n.messages
            .filter((m) => m.type === "output")
            .map((m) => m.text)
            .join("\n\n"),
        })),
      });
      const blob = new Blob([res.markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      setExportNotice(`Dışa aktarıldı: exports/${res.filename}`);
      window.setTimeout(() => setExportNotice(null), 5000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Markdown dışa aktarılamadı.");
    }
  }
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
  const chatMessagesEndRef = useRef<HTMLDivElement | null>(null);
  const [linkingFromNodeId, setLinkingFromNodeId] = useState<string | null>(null);
  const [singleRunPrompt, setSingleRunPrompt] = useState("");
  const [singleRunningNodeId, setSingleRunningNodeId] = useState<string | null>(null);
  const singleAbortRef = useRef<AbortController | null>(null);

  // UX enhancements: canvas zoom, toasts, in-app modals, shortcuts, copy state
  const [canvasZoom, setCanvasZoom] = useState(1);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [dialog, setDialog] = useState<StudioDialog | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [ragEnabled, setRagEnabled] = useState(true);
  const pendingRagSourcesRef = useRef<RagSource[]>([]);
  const isDesktop = useMemo(() => isTauriRuntime(), []);

  const pushToast = useCallback((type: ToastItem["type"], text: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, type, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3600);
  }, []);

  const copyText = useCallback(
    async (key: string, text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        pushToast("success", "Panoya kopyalandı.");
        window.setTimeout(() => {
          setCopiedKey((cur) => (cur === key ? null : cur));
        }, 1600);
      } catch {
        pushToast("error", "Panoya kopyalanamadı.");
      }
    },
    [pushToast],
  );

  const [projects, setProjects] = useState<Project[]>([]);
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectColor, setNewProjectColor] = useState(PROJECT_COLORS[0]);
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [decisionsModal, setDecisionsModal] = useState<{
    project: Project;
    decisions: ProjectDecision[];
  } | null>(null);
  const [newDecisionTitle, setNewDecisionTitle] = useState("");
  const [newDecisionSummary, setNewDecisionSummary] = useState("");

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
    const [capRes, presetRes, projRes] = await Promise.all([
      fetchCapabilities(),
      fetchPresets(),
      fetchProjects().catch(() => ({ projects: [] as Project[] })),
    ]);
    setProfiles(capRes.profiles);
    setDomainLabels(capRes.domainLabels);
    setPresets(presetRes.presets);
    setProjects(projRes.projects);
  }, []);

  useEffect(() => {
    void loadMeta().catch(() => undefined);
  }, [loadMeta]);

  useEffect(() => {
    if (!sessionMenu && !nodeMenu && !projectMenu) return;
    const close = () => {
      setSessionMenu(null);
      setNodeMenu(null);
      setProjectMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [sessionMenu, nodeMenu, projectMenu]);

  useEffect(() => {
    if (!error) return;
    pushToast("error", error);
  }, [error, pushToast]);

  useEffect(() => {
    chatMessagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [activeTask?.id, activeTask?.chatMessages.length]);

  useEffect(() => {
    const el = chatInputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(140, Math.max(40, el.scrollHeight))}px`;
  }, [chatInput, showChatPanel]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (e.key === "Escape") {
        if (dialog) {
          setDialog(null);
          return;
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false);
          return;
        }
        if (decisionsModal) {
          setDecisionsModal(null);
          return;
        }
        if (linkingFromNodeId) {
          setLinkingFromNodeId(null);
          return;
        }
        if (sessionMenu || nodeMenu || projectMenu) {
          setSessionMenu(null);
          setNodeMenu(null);
          setProjectMenu(null);
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === "b" && !isEditable) {
          e.preventDefault();
          setSidebarOpen((v) => !v);
        } else if (lower === "j" && !isEditable) {
          e.preventDefault();
          toggleCollapseDrawer();
        } else if (e.key === "\\" && !isEditable) {
          e.preventDefault();
          setShowChatPanel((v) => !v);
        } else if (e.key === "/" || e.key === "?") {
          e.preventDefault();
          setShortcutsOpen((v) => !v);
        } else if (lower === "n" && !isEditable) {
          e.preventDefault();
          handleCreateTask();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dialog, shortcutsOpen, decisionsModal, linkingFromNodeId, sessionMenu, nodeMenu]);

  const updateTask = useCallback((taskId: string, updater: (t: StudioTask) => StudioTask) => {
    setTasks((prev) => prev.map((t) => (t.id === taskId ? updater(t) : t)));
  }, []);

  function handleCreateTask() {
    const next = createBlankTask(tasks.length + 1, readySummary);
    setTasks((prev) => [next, ...prev]);
    setActiveTaskId(next.id);
    onChangeSecondaryView(null);
    setSessionMenu(null);
  }

  function handleCreateTaskInProject(projectId: string) {
    const next = { ...createBlankTask(tasks.length + 1, readySummary), projectId };
    setTasks((prev) => [next, ...prev]);
    setCollapsedProjects((prev) => ({ ...prev, [projectId]: false }));
    setActiveTaskId(next.id);
    onChangeSecondaryView(null);
    setProjectMenu(null);
    setShowChatPanel(true);
    window.setTimeout(() => chatInputRef.current?.focus(), 40);
  }

  async function handleRenameProject(projectId: string) {
    const proj = projects.find((p) => p.id === projectId);
    setProjectMenu(null);
    if (!proj) return;
    const nextName = window.prompt("Yeni proje adı:", proj.name)?.trim();
    if (!nextName || nextName === proj.name) return;
    try {
      const { project } = await updateProject(projectId, { name: nextName });
      setProjects((prev) => prev.map((p) => (p.id === projectId ? project : p)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Proje adı güncellenemedi.");
    }
  }

  async function handleChangeProjectColor(projectId: string, color: string) {
    setProjectMenu(null);
    try {
      const { project } = await updateProject(projectId, { color });
      setProjects((prev) => prev.map((p) => (p.id === projectId ? project : p)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Proje rengi güncellenemedi.");
    }
  }

  function openSession(taskId: string) {
    setActiveTaskId(taskId);
    onChangeSecondaryView(null);
    setSessionMenu(null);
  }

  function renameSession(taskId: string) {
    const current = tasks.find((t) => t.id === taskId);
    setSessionMenu(null);
    if (!current) return;
    setDialog({ kind: "rename-session", taskId, value: current.title });
  }

  function confirmRenameSession(taskId: string, nextTitle: string) {
    const clean = nextTitle.trim();
    setDialog(null);
    if (!clean) return;
    updateTask(taskId, (t) => ({ ...t, title: clean, updatedAt: nowShort() }));
    pushToast("success", "Oturum adı güncellendi.");
  }

  function deleteSession(taskId: string) {
    const current = tasks.find((t) => t.id === taskId);
    setSessionMenu(null);
    if (!current) return;
    if (current.status === "running") {
      setError("Çalışan oturum silinemez. Önce durdurun.");
      return;
    }
    setDialog({ kind: "delete-session", taskId, title: current.title });
  }

  function confirmDeleteSession(taskId: string) {
    setDialog(null);
    setTasks((prev) => {
      const next = prev.filter((t) => t.id !== taskId);
      if (next.length === 0) {
        const blank = createBlankTask(1, readySummary);
        setActiveTaskId(blank.id);
        return [blank];
      }
      if (activeTaskId === taskId) {
        setActiveTaskId(next[0].id);
      }
      return next;
    });
    pushToast("info", "Oturum silindi.");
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
      model:
        nextPlan.decidedBy === "user_override"
          ? "Kullanıcı Müdahalesi"
          : (nextPlan.managerLabel ?? "Yetenek Router"),
      color: "#3b82f6",
      x: 330,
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

    const colors = ["#10b981", "#f59e0b", "#ec4899", "#06b6d4", "#a855f7"];
    const stepIndexById = new Map<string, number>();
    nextPlan.steps.forEach((s, idx) => stepIndexById.set(s.id, idx));

    const hasExplicitDag = nextPlan.steps.some(
      (s) => (s.dependsOn && s.dependsOn.length > 0) || Boolean(s.parentStepId) || Boolean(s.isSubAgent),
    );

    const depths = new Map<number, number>();
    const computeDepth = (idx: number, visited = new Set<number>()): number => {
      if (depths.has(idx)) return depths.get(idx)!;
      if (visited.has(idx)) return 0;
      visited.add(idx);
      const step = nextPlan.steps[idx];
      if (!hasExplicitDag) {
        depths.set(idx, idx);
        return idx;
      }
      const parents: number[] = [];
      if (step.parentStepId && stepIndexById.has(step.parentStepId)) {
        parents.push(stepIndexById.get(step.parentStepId)!);
      }
      for (const depId of step.dependsOn ?? []) {
        if (stepIndexById.has(depId)) {
          parents.push(stepIndexById.get(depId)!);
        }
      }
      const d = parents.length === 0 ? 0 : Math.max(...parents.map((p) => computeDepth(p, visited))) + 1;
      depths.set(idx, d);
      return d;
    };

    const columnBuckets = new Map<number, number[]>();
    nextPlan.steps.forEach((_, idx) => {
      const d = computeDepth(idx);
      const bucket = columnBuckets.get(d) ?? [];
      bucket.push(idx);
      columnBuckets.set(d, bucket);
    });

    const stepNodes: GridNode[] = nextPlan.steps.map((step, idx) => {
      const depth = depths.get(idx) ?? idx;
      const bucket = columnBuckets.get(depth) ?? [idx];
      const row = bucket.indexOf(idx);
      const y =
        bucket.length === 1
          ? 110
          : 36 + row * 172;
      const baseRole =
        step.targetType === "cli" ? "Oturumlu CLI" : step.targetType === "agent" ? "Ajan" : "Model";

      return {
        id: `${taskId}_step_${idx}`,
        stepIndex: idx,
        name: step.name,
        role: step.isSubAgent ? `Alt Ajan · ${baseRole}` : baseRole,
        model: step.targetLabel,
        color: colors[idx % colors.length],
        x: 620 + depth * 290,
        y,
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
          isSubAgent: Boolean(step.isSubAgent),
          dependsOn: step.dependsOn ?? [],
        },
      };
    });

    const nextEdges: GridEdge[] = [{ from: triggerNode.id, to: coordinatorNode.id }];
    if (stepNodes.length > 0) {
      if (!hasExplicitDag) {
        nextEdges.push({ from: coordinatorNode.id, to: stepNodes[0].id });
        for (let i = 1; i < stepNodes.length; i++) {
          nextEdges.push({ from: stepNodes[i - 1].id, to: stepNodes[i].id });
        }
      } else {
        nextPlan.steps.forEach((step, idx) => {
          const targetNodeId = stepNodes[idx].id;
          const upstreamIds = new Set<string>();
          if (step.parentStepId && stepIndexById.has(step.parentStepId)) {
            upstreamIds.add(stepNodes[stepIndexById.get(step.parentStepId)!].id);
          }
          for (const depId of step.dependsOn ?? []) {
            if (stepIndexById.has(depId)) {
              upstreamIds.add(stepNodes[stepIndexById.get(depId)!].id);
            }
          }
          if (upstreamIds.size === 0) {
            nextEdges.push({ from: coordinatorNode.id, to: targetNodeId });
          } else {
            for (const fromId of upstreamIds) {
              nextEdges.push({ from: fromId, to: targetNodeId });
            }
          }
        });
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
        projectId: activeTask.projectId ?? null,
        ragEnabled,
        ...managerRequestFromKey(activeTask.orchestratorModelKey),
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

  function collectPriorSteps(task: StudioTask): PriorStepContext[] {
    return task.nodes
      .filter((n) => n.stepIndex !== undefined && (n.status === "done" || n.status === "stopped" || n.status === "error" || n.status === "running"))
      .map((n) => {
        const lastOut = [...n.messages].reverse().find((m) => m.type === "output")?.text ?? "";
        return {
          name: n.name,
          status: n.status === "done" ? "done" : n.status === "error" ? "error" : "stopped",
          output: lastOut.trim() || "(Çıktı henüz yok)",
        };
      });
  }

  function handleOrchestrationEvent(taskId: string, ev: OrchestrationEvent) {
    if (ev.type === "run_started") {
      activeRunIdRef.current = ev.runId;
      setActiveRunId(ev.runId);
      pendingRagSourcesRef.current = [];
    } else if (ev.type === "rag_context") {
      pendingRagSourcesRef.current = ev.sources;
      const fileSources = ev.sources.filter((source) => source.kind === "file");
      if (fileSources.length > 0) {
        updateTask(taskId, (t) => ({
          ...t,
          chatMessages: [
            ...t.chatMessages,
            {
              sender: "RAG",
              role: "agent",
              time: nowShort(),
              text: `${ev.indexLabel ?? "Klasör"} kaynağından ${fileSources.length} parça getirildi.`,
              sources: ev.sources,
            },
          ],
        }));
      }
    } else if (ev.type === "manager_intervention") {
      updateTask(taskId, (t) => ({
        ...t,
        chatMessages: [
          ...t.chatMessages,
          {
            sender: "Yönetici Ajan",
            role: "agent",
            time: nowShort(),
            text: `Müdahale değerlendirildi: ${ev.note}`,
          },
        ],
      }));
    } else if (ev.type === "plan_ready") {
      const { nextNodes, nextEdges } = buildGraphFromPlan(taskId, ev.plan);
      updateTask(taskId, (t) => {
        const lastMsg = t.chatMessages[t.chatMessages.length - 1];
        const alreadyLogged =
          lastMsg?.role === "agent" && lastMsg.text.includes(ev.plan.reasoning);
        return {
          ...t,
          plan: ev.plan,
          nodes: nextNodes,
          edges: nextEdges,
          chatMessages: alreadyLogged
            ? t.chatMessages
            : [
                ...t.chatMessages,
                {
                  sender: "Yönetici Ajan",
                  role: "agent",
                  time: nowShort(),
                  text: ev.plan.reasoning,
                },
              ],
        };
      });
    } else if (ev.type === "subagent_spawned") {
      const parentNodeId = `${taskId}_step_${ev.parentStepIndex}`;
      const newNodeId = `${taskId}_step_${ev.stepIndex}`;
      const tNow = nowFull();
      updateTask(taskId, (t) => {
        const parent = t.nodes.find((n) => n.id === parentNodeId);
        const existingSubs = t.edges.filter((e) => e.from === parentNodeId).length;
        const candidateX = (parent?.x ?? 500) + 245;
        let candidateY = Math.max(24, (parent?.y ?? 110) + existingSubs * 124 - 44);
        // Mevcut düğümlerle çakışmayı engelle
        while (
          t.nodes.some(
            (n) => Math.abs(n.x - candidateX) < 190 && Math.abs(n.y - candidateY) < 96,
          )
        ) {
          candidateY += 120;
        }
        const subNode: GridNode = {
          id: newNodeId,
          stepIndex: ev.stepIndex,
          name: ev.step.name,
          role: "Alt Ajan · Dinamik",
          model: ev.step.targetLabel,
          color: "#a855f7",
          x: candidateX,
          y: candidateY,
          status: "idle",
          duration: "—",
          systemPrompt: ev.step.instruction,
          messages: [
            {
              from: parent?.name ?? "Üst Ajan",
              to: ev.step.name,
              time: tNow,
              type: "handoff",
              text: ev.step.instruction,
            },
          ],
          steps: [
            {
              name: "Alt Ajan Açıldı",
              tool: "subagent.spawn",
              duration: "0ms",
              status: "done",
              detail: ev.step.targetLabel,
            },
          ],
          jsonOutput: {
            parentStepIndex: ev.parentStepIndex,
            targetType: ev.step.targetType,
            targetId: ev.step.targetId,
            model: ev.step.model,
            isSubAgent: true,
          },
        };
        return {
          ...t,
          plan: t.plan ? { ...t.plan, steps: [...t.plan.steps, ev.step] } : t.plan,
          nodes: [...t.nodes, subNode],
          edges: [...t.edges, { from: parentNodeId, to: newNodeId }],
          openTabs: t.openTabs.includes(newNodeId) ? t.openTabs : [...t.openTabs, newNodeId],
        };
      });
    } else if (ev.type === "step_waiting") {
      const nodeId = `${taskId}_step_${ev.stepIndex}`;
      updateTask(taskId, (t) => ({
        ...t,
        nodes: t.nodes.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                status: "waiting",
                steps: [
                  ...n.steps,
                  {
                    name: "Alt Ajanlar Bekleniyor",
                    tool: "subagent.wait",
                    duration: "…",
                    status: "waiting",
                    detail: ev.reason,
                  },
                ],
              }
            : n,
        ),
      }));
    } else if (ev.type === "step_start") {
      const nodeId = `${taskId}_step_${ev.stepIndex}`;
      updateTask(taskId, (t) => ({
        ...t,
        selectedNodeId: nodeId,
        openTabs: t.openTabs.includes(nodeId) ? t.openTabs : [...t.openTabs, nodeId],
        nodes: t.nodes.map((n) => {
          if (n.id !== nodeId) return n;
          const isResumingAfterWait = n.status === "waiting";
          const nextSteps = isResumingAfterWait
            ? [
                ...n.steps.map((s) =>
                  s.status === "waiting" ? { ...s, status: "done" as NodeStatus, duration: "✓" } : s,
                ),
                {
                  name: "Alt Ajan Sonuçları Entegre Ediliyor",
                  tool: `${ev.step.targetType}.${ev.step.targetId}`,
                  duration: "…",
                  status: "running" as NodeStatus,
                  detail: ev.step.targetLabel,
                },
              ]
            : [
                ...n.steps,
                {
                  name: "Görev Yürütülüyor",
                  tool: `${ev.step.targetType}.${ev.step.targetId}`,
                  duration: "…",
                  status: "running" as NodeStatus,
                  detail: ev.step.targetLabel,
                },
              ];
          const hasOpenOutput =
            isResumingAfterWait &&
            n.messages.length > 0 &&
            n.messages[n.messages.length - 1].type === "output";
          return {
            ...n,
            model: ev.step.targetLabel,
            status: "running",
            messages: hasOpenOutput
              ? n.messages
              : [
                  ...n.messages,
                  { from: n.name, to: "Canlı Akış", time: nowFull(), type: "output", text: "" },
                ],
            steps: nextSteps,
          };
        }),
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
    } else if (ev.type === "step_stopped") {
      const nodeId = `${taskId}_step_${ev.stepIndex}`;
      const durText = `${(ev.latencyMs / 1000).toFixed(1)}s`;
      updateTask(taskId, (t) => ({
        ...t,
        nodes: t.nodes.map((n) => {
          if (n.id !== nodeId) return n;
          const msgs = [...n.messages];
          const last = msgs[msgs.length - 1];
          if (last && last.type === "output") {
            msgs[msgs.length - 1] = { ...last, text: ev.partialOutput };
          } else {
            msgs.push({ from: "Sistem", to: n.name, time: nowFull(), type: "output", text: ev.partialOutput });
          }
          return {
            ...n,
            status: "stopped",
            duration: durText,
            messages: msgs,
            steps: [
              ...n.steps,
              { name: "Durduruldu", tool: "user.stop", duration: durText, status: "stopped", detail: ev.reason },
            ],
            jsonOutput: { ...n.jsonOutput, status: "stopped", latencyMs: ev.latencyMs },
          };
        }),
        chatMessages: [
          ...t.chatMessages,
          { sender: "Sistem", role: "agent", time: nowShort(), text: ev.reason },
        ],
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
        status:
          ev.status === "completed" ? "done" : ev.status === "stopped" ? "stopped" : "error",
        updatedAt: nowShort(),
        nodes: t.nodes.map((n) =>
          n.status === "running" || n.status === "waiting"
            ? { ...n, status: ev.status === "stopped" ? "stopped" : "done" }
            : n,
        ),
        chatMessages:
          ev.finalOutput
            ? [
                ...t.chatMessages,
                {
                  sender:
                    ev.finalStepName ??
                    [...t.nodes].reverse().find((n) => !n.role.includes("Dinamik"))?.name ??
                    t.nodes[t.nodes.length - 1]?.name ??
                    "Yönetici Ajan",
                  role: "agent",
                  time: nowShort(),
                  text: ev.finalOutput,
                  sources: pendingRagSourcesRef.current,
                },
              ]
            : t.chatMessages,
      }));
    }
  }

  async function handleStopRun() {
    const runId = activeRunIdRef.current;
    const taskId = runningTaskId;
    if (runId) {
      await cancelOrchestrationRun(runId).catch(() => undefined);
    }
    abortRef.current?.abort();
    if (taskId) {
      updateTask(taskId, (t) => ({
        ...t,
        status: "stopped",
        updatedAt: nowShort(),
        nodes: t.nodes.map((n) =>
          n.status === "running" || n.status === "waiting" ? { ...n, status: "stopped" } : n,
        ),
        chatMessages: [
          ...t.chatMessages,
          {
            sender: "Sistem",
            role: "agent",
            time: nowShort(),
            text: "Akış durduruldu. Yeni bir yönlendirme yazarsanız Yönetici Ajan mevcut durumu değerlendirip devam edecektir.",
          },
        ],
      }));
    }
  }

  async function handleStopStep(stepIndex: number) {
    const runId = activeRunIdRef.current;
    if (!runId) return;
    await cancelOrchestrationStep(runId, stepIndex).catch(() => undefined);
  }

  async function handleUserIntervention(messageOverride?: string) {
    if (!activeTask) return;
    const taskId = activeTask.id;
    const message = (messageOverride ?? chatInput).trim();
    if (!message) return;

    const priorSteps = collectPriorSteps(activeTask);
    const originalTask = activeTask.plan?.task || activeTask.subtitle || message;

    // Eğer şu an çalışıyorsa önce mevcut akışı iptal et
    if (runningTaskId === taskId) {
      const runId = activeRunIdRef.current;
      if (runId) {
        await cancelOrchestrationRun(runId).catch(() => undefined);
      }
      abortRef.current?.abort();
      await new Promise((r) => setTimeout(r, 120));
    }

    setError(null);
    setChatInput("");
    setRunningTaskId(taskId);
    const tShort = nowShort();
    updateTask(taskId, (t) => ({
      ...t,
      status: "running",
      updatedAt: tShort,
      chatMessages: [
        ...t.chatMessages,
        { sender: "Kullanıcı (Müdahale)", role: "user", time: tShort, text: message },
      ],
    }));

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await interveneOrchestration(
        {
          originalTask,
          intervention: message,
          priorSteps,
          workspaceDir: workspaceDir.trim() || undefined,
          presetId: activeTask.presetId || null,
          projectId: activeTask.projectId ?? null,
          ragEnabled,
          ...managerRequestFromKey(activeTask.orchestratorModelKey),
        },
        (ev) => handleOrchestrationEvent(taskId, ev),
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : "Müdahale çalıştırılamadı.";
        setError(msg);
        updateTask(taskId, (t) => ({
          ...t,
          status: "error",
          nodes: t.nodes.map((n) => (n.status === "running" ? { ...n, status: "error" } : n)),
        }));
      }
    } finally {
      abortRef.current = null;
      activeRunIdRef.current = null;
      setActiveRunId(null);
      setRunningTaskId(null);
      await loadMeta().catch(() => undefined);
    }
  }

  async function runActiveTask(promptOverride?: string) {
    if (!activeTask) return;
    const text = (promptOverride ?? chatInput).trim();

    // Çalışırken mesaj gönderildiyse veya durdurulmuş bir görevde yeni yönlendirme yazıldıysa yönetici müdahale akışını kullan
    if (runningTaskId === activeTask.id && text) {
      await handleUserIntervention(text);
      return;
    }
    if (runningTaskId) return;

    if (
      text &&
      (activeTask.status === "stopped" || activeTask.status === "error") &&
      collectPriorSteps(activeTask).length > 0
    ) {
      await handleUserIntervention(text);
      return;
    }

    const taskId = activeTask.id;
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
          ? {
              plan: explicitPlan,
              workspaceDir: workspaceDir.trim() || undefined,
              projectId: activeTask.projectId ?? null,
              ragEnabled,
            }
          : {
              task: text,
              workspaceDir: workspaceDir.trim() || undefined,
              presetId: activeTask.presetId || null,
              projectId: activeTask.projectId ?? null,
              ragEnabled,
              ...managerRequestFromKey(activeTask.orchestratorModelKey),
            },
        (ev) => handleOrchestrationEvent(taskId, ev),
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
      activeRunIdRef.current = null;
      setActiveRunId(null);
      setRunningTaskId(null);
      await loadMeta().catch(() => undefined);
    }
  }

  function addAgentFromPalette(agent: Agent, idx: number) {
    if (!activeTask) return;
    const newId = `ag_${Date.now().toString(36)}`;
    const anchorNode =
      activeTask.nodes.find((n) => n.id === activeTask.selectedNodeId) ??
      activeTask.nodes[activeTask.nodes.length - 1];
    const resolvedModelLabel = agent.model
      ? (modelOptions.find((o) => o.providerId === agent.providerId && o.model === agent.model)
          ?.label ?? agent.model)
      : `Auto · ${resolveAutoManagerLabel(orchestratorSettings, modelOptions)}`;
    const candidateX = anchorNode ? anchorNode.x + 235 : 140;
    let candidateY = anchorNode ? anchorNode.y : 110;
    while (
      activeTask.nodes.some(
        (n) => Math.abs(n.x - candidateX) < 185 && Math.abs(n.y - candidateY) < 92,
      )
    ) {
      candidateY += 116;
    }
    const newNode: GridNode = {
      id: newId,
      agentId: agent.id,
      isManual: true,
      name: `${agent.name} #${activeTask.nodes.length}`,
      role: agent.role,
      model: resolvedModelLabel,
      color: colorForAgent(agent.id, idx),
      x: candidateX,
      y: candidateY,
      status: "idle",
      duration: "—",
      systemPrompt: agent.systemPrompt || `${agent.name} olarak bağlı ajandan gelen görevi yürütür.`,
      messages: [
        {
          from: "Sistem",
          to: agent.name,
          time: nowFull(),
          type: "thought",
          text: anchorNode
            ? `Grid'e eklendi ve "${anchorNode.name}" düğümüne bağlandı.`
            : "Görev gridine eklendi.",
        },
      ],
      steps: [
        {
          name: "Ajan Oluşturma",
          tool: `agent.${agent.id}`,
          duration: "0ms",
          status: "done",
          detail: resolvedModelLabel,
        },
      ],
      jsonOutput: {
        agentId: agent.id,
        agent: agent.name,
        role: agent.role,
        isManual: true,
        model: agent.model ?? "auto",
      },
    };
    updateTask(activeTask.id, (t) => ({
      ...t,
      nodes: [...t.nodes, newNode],
      edges: anchorNode ? [...t.edges, { from: anchorNode.id, to: newId }] : t.edges,
      selectedNodeId: newId,
      openTabs: t.openTabs.includes(newId) ? t.openTabs : [...t.openTabs, newId],
      activeTab: newId,
    }));
    setPaletteOpen(false);
    setDrawerCollapsed(false);
  }

  function connectNodes(fromId: string, toId: string) {
    if (!activeTask || fromId === toId) {
      setLinkingFromNodeId(null);
      return;
    }
    updateTask(activeTask.id, (t) => {
      const exists = t.edges.some((e) => e.from === fromId && e.to === toId);
      if (exists) return t;
      return { ...t, edges: [...t.edges, { from: fromId, to: toId }] };
    });
    setLinkingFromNodeId(null);
  }

  function clearNodeEdges(nodeId: string) {
    if (!activeTask) return;
    updateTask(activeTask.id, (t) => ({
      ...t,
      edges: t.edges.filter((e) => e.from !== nodeId),
    }));
    setNodeMenu(null);
  }

  function deleteCanvasNode(nodeId: string) {
    if (!activeTask) return;
    const target = activeTask.nodes.find((n) => n.id === nodeId);
    if (!target) return;
    if (isChatTrigger(target) || isManagerNode(target)) {
      setError("Tetikleyici ve Yönetici Ajan düğümleri silinemez.");
      setNodeMenu(null);
      return;
    }
    updateTask(activeTask.id, (t) => {
      const nextNodes = t.nodes.filter((n) => n.id !== nodeId);
      const nextEdges = t.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
      const nextTabs = t.openTabs.filter((id) => id !== nodeId);
      return {
        ...t,
        nodes: nextNodes,
        edges: nextEdges,
        openTabs: nextTabs,
        selectedNodeId: t.selectedNodeId === nodeId ? (nextNodes[1]?.id ?? nextNodes[0]?.id ?? "") : t.selectedNodeId,
        activeTab: t.activeTab === nodeId ? (nextTabs[nextTabs.length - 1] ?? nextNodes[1]?.id ?? "") : t.activeTab,
      };
    });
    setNodeMenu(null);
  }

  function getLatestNodeOutput(node: GridNode): string {
    const outs = node.messages.filter((m) => m.type === "output" && m.text.trim());
    return outs.length > 0 ? outs[outs.length - 1].text : "";
  }

  async function runSingleCanvasNode(
    nodeId: string,
    promptOverride?: string,
    explicitUpstream?: Array<{ name: string; role?: string; output: string }>,
  ) {
    if (!activeTask || runningTaskId || singleRunningNodeId) return;
    const node = activeTask.nodes.find((n) => n.id === nodeId);
    if (!node || isChatTrigger(node)) return;

    const taskId = activeTask.id;
    const incomingIds = activeTask.edges.filter((e) => e.to === nodeId).map((e) => e.from);
    const upstreamOutputs =
      explicitUpstream ??
      incomingIds
        .map((id) => activeTask.nodes.find((n) => n.id === id))
        .filter((n): n is GridNode => Boolean(n))
        .map((n) => ({ name: n.name, role: n.role, output: getLatestNodeOutput(n) }))
        .filter((u) => u.output.trim().length > 0);

    const promptText =
      (promptOverride ?? singleRunPrompt).trim() ||
      (upstreamOutputs.length > 0
        ? `Bağlı üst ajanın (${upstreamOutputs.map((u) => u.name).join(", ")}) çıktısını kendi rolün (${node.role}) doğrultusunda incele, doğrula/test et ve somut sonuç raporu üret.`
        : node.systemPrompt || `${node.name} rolüyle görevi yürüt.`);

    const matchedOpt = modelOptions.find(
      (o) => o.label === node.model || o.model === node.model,
    );
    const wantsAuto = !node.model || node.model.startsWith("Auto");

    setError(null);
    setSingleRunningNodeId(nodeId);
    setNodeMenu(null);
    if (!promptOverride) setSingleRunPrompt("");

    const controller = new AbortController();
    singleAbortRef.current = controller;

    updateTask(taskId, (t) => ({
      ...t,
      selectedNodeId: nodeId,
      openTabs: t.openTabs.includes(nodeId) ? t.openTabs : [...t.openTabs, nodeId],
      activeTab: nodeId,
      nodes: t.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              status: "running",
              messages: [
                ...n.messages,
                {
                  from: upstreamOutputs.length > 0 ? upstreamOutputs.map((u) => u.name).join(", ") : "Kullanıcı",
                  to: n.name,
                  time: nowFull(),
                  type: "input",
                  text: promptText,
                },
                { from: n.name, to: "Canlı Akış", time: nowFull(), type: "output", text: "" },
              ],
              steps: [
                ...n.steps,
                {
                  name: "Tekil Çalıştırma",
                  tool: "node.run",
                  duration: "…",
                  status: "running",
                  detail: promptText.slice(0, 90),
                },
              ],
            }
          : n,
      ),
    }));
    setDrawerCollapsed(false);

    try {
      await runSingleNode(
        {
          nodeName: node.name,
          role: node.role,
          systemPrompt: node.systemPrompt,
          agentId: node.agentId ?? null,
          providerId: wantsAuto ? null : (matchedOpt?.providerId ?? null),
          model: wantsAuto ? "auto" : (matchedOpt?.model ?? node.model),
          prompt: promptText,
          upstreamOutputs,
          workspaceDir: workspaceDir.trim() || undefined,
          projectId: activeTask.projectId ?? null,
          ragEnabled,
        },
        (ev) => {
          if (ev.type === "start") {
            updateTask(taskId, (t) => ({
              ...t,
              nodes: t.nodes.map((n) =>
                n.id === nodeId ? { ...n, model: ev.resolvedModel } : n,
              ),
            }));
          } else if (ev.type === "delta") {
            updateTask(taskId, (t) => ({
              ...t,
              nodes: t.nodes.map((n) => {
                if (n.id !== nodeId) return n;
                const msgs = [...n.messages];
                const last = msgs[msgs.length - 1];
                if (last && last.type === "output") {
                  msgs[msgs.length - 1] = { ...last, text: last.text + ev.text };
                }
                return { ...n, messages: msgs };
              }),
            }));
          } else if (ev.type === "done") {
            const durText = `${(ev.latencyMs / 1000).toFixed(1)}s`;
            updateTask(taskId, (t) => ({
              ...t,
              updatedAt: nowShort(),
              nodes: t.nodes.map((n) => {
                if (n.id !== nodeId) return n;
                const msgs = [...n.messages];
                const last = msgs[msgs.length - 1];
                if (last && last.type === "output") {
                  msgs[msgs.length - 1] = { ...last, text: ev.output };
                }
                const nextSteps = n.steps.map((s, idx) =>
                  idx === n.steps.length - 1
                    ? { ...s, duration: durText, status: "done" as NodeStatus }
                    : s,
                );
                return {
                  ...n,
                  status: "done",
                  duration: durText,
                  model: ev.resolvedModel,
                  messages: msgs,
                  steps: nextSteps,
                };
              }),
              chatMessages: [
                ...t.chatMessages,
                {
                  sender: `${node.name} (Tekil)`,
                  role: "agent",
                  time: nowShort(),
                  text: ev.output,
                },
              ],
            }));
          } else if (ev.type === "error") {
            const durText = `${(ev.latencyMs / 1000).toFixed(1)}s`;
            updateTask(taskId, (t) => ({
              ...t,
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
                    }
                  : n,
              ),
            }));
          }
        },
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "Tekil ajan çalıştırılamadı.");
      }
    } finally {
      singleAbortRef.current = null;
      setSingleRunningNodeId(null);
      await loadMeta().catch(() => undefined);
    }
  }

  async function runFeedbackFixRound(sourceNodeId: string) {
    if (!activeTask || runningTaskId || singleRunningNodeId) return;
    const sourceNode = activeTask.nodes.find((n) => n.id === sourceNodeId);
    if (!sourceNode) return;
    const feedback = getLatestNodeOutput(sourceNode);
    if (!feedback.trim()) {
      setError("Geri bildirim göndermek için önce bu ajanı çalıştırın.");
      return;
    }
    // Bağlı üst (veya hedef) kodlayıcı düğümü bul
    const upstreamIds = activeTask.edges.filter((e) => e.to === sourceNodeId).map((e) => e.from);
    const downstreamIds = activeTask.edges.filter((e) => e.from === sourceNodeId).map((e) => e.to);
    const targetNode =
      [...upstreamIds, ...downstreamIds]
        .map((id) => activeTask.nodes.find((n) => n.id === id))
        .find((n) => n && !isChatTrigger(n) && !isManagerNode(n)) ?? null;
    if (!targetNode) {
      setError("Düzeltme turu için bağlı bir çalışan ajan bulunamadı. Önce 🔗 ile bağlayın.");
      return;
    }
    await runSingleCanvasNode(
      targetNode.id,
      `"${sourceNode.name}" (${sourceNode.role}) ajanından gelen test/inceleme sonuçlarını incele. Gerekli düzeltmeleri uygula (veya düzeltme önerisini netleştir) ve güncellenmiş çıktını sun.`,
      [{ name: sourceNode.name, role: sourceNode.role, output: feedback }],
    );
  }

  async function handleCreateProject() {
    const name = newProjectName.trim();
    if (!name) return;
    setError(null);
    try {
      const res = await createProject({
        name,
        color: newProjectColor,
        workspaceDir: workspaceDir.trim() || null,
      });
      setProjects((prev) => [res.project, ...prev]);
      setNewProjectName("");
      setCreatingProject(false);
      if (activeTask && !activeTask.projectId) {
        updateTask(activeTask.id, (t) => ({ ...t, projectId: res.project.id }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Proje oluşturulamadı.");
    }
  }

  function handleDeleteProject(projectId: string) {
    const proj = projects.find((p) => p.id === projectId);
    if (!proj) return;
    setDialog({ kind: "delete-project", projectId, name: proj.name });
  }

  async function confirmDeleteProject(projectId: string) {
    setDialog(null);
    await deleteProject(projectId).catch(() => undefined);
    setProjects((prev) => prev.filter((p) => p.id !== projectId));
    setTasks((prev) =>
      prev.map((t) => (t.projectId === projectId ? { ...t, projectId: null } : t)),
    );
    pushToast("info", "Proje silindi. Bağlı sohbetler korundu.");
  }

  function assignTaskToProject(taskId: string, projectId: string | null) {
    updateTask(taskId, (t) => ({ ...t, projectId }));
    setSessionMenu(null);
  }

  async function openProjectDecisions(project: Project) {
    try {
      const res = await fetchProjectDecisions(project.id);
      setDecisionsModal({ project: res.project, decisions: res.decisions });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Proje kararları yüklenemedi.");
    }
  }

  async function handleAddManualDecision() {
    if (!decisionsModal || !newDecisionSummary.trim()) return;
    const res = await createProjectDecision(decisionsModal.project.id, {
      title: newDecisionTitle.trim() || "Manuel Proje Kararı",
      summary: newDecisionSummary.trim(),
    });
    setDecisionsModal((prev) =>
      prev ? { ...prev, decisions: [res.decision, ...prev.decisions] } : null,
    );
    setNewDecisionTitle("");
    setNewDecisionSummary("");
    void loadMeta().catch(() => undefined);
  }

  async function handleDeleteDecision(decisionId: string) {
    if (!decisionsModal) return;
    await deleteProjectDecision(decisionsModal.project.id, decisionId).catch(() => undefined);
    setDecisionsModal((prev) =>
      prev ? { ...prev, decisions: prev.decisions.filter((d) => d.id !== decisionId) } : null,
    );
    void loadMeta().catch(() => undefined);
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

  function handleChatResizePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsResizingChat(true);

    const onMove = (ev: PointerEvent) => {
      const maxW = Math.min(680, Math.floor(window.innerWidth * 0.55));
      const nextW = Math.min(maxW, Math.max(280, Math.round(window.innerWidth - ev.clientX)));
      setChatPanelWidth(nextW);
    };

    const onUp = () => {
      setIsResizingChat(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function handleCanvasPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 && e.button !== 1) return;
    const target = e.target as HTMLElement | null;
    if (e.button === 0 && target?.closest(".node-card, button, input, select, textarea, .canvas-controls, .canvas-link-banner")) {
      return;
    }
    const scroller = canvasScrollRef.current;
    if (!scroller) return;
    e.preventDefault();
    setIsPanningCanvas(true);
    const startX = e.clientX;
    const startY = e.clientY;
    const startLeft = scroller.scrollLeft;
    const startTop = scroller.scrollTop;

    const onMove = (ev: PointerEvent) => {
      scroller.scrollLeft = startLeft - (ev.clientX - startX);
      scroller.scrollTop = startTop - (ev.clientY - startY);
    };

    const onUp = () => {
      setIsPanningCanvas(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function adjustZoom(delta: number) {
    setCanvasZoom((z) => Math.min(1.4, Math.max(0.6, Math.round((z + delta) * 100) / 100)));
  }

  function handleCanvasWheel(e: React.WheelEvent<HTMLDivElement>) {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    adjustZoom(e.deltaY < 0 ? 0.1 : -0.1);
  }

  function autoLayoutNodes() {
    if (!activeTask || activeTask.nodes.length === 0) return;
    const nodes = activeTask.nodes;
    const edges = activeTask.edges;
    const incoming = new Map<string, string[]>();
    nodes.forEach((n) => incoming.set(n.id, []));
    edges.forEach((e) => {
      if (incoming.has(e.to)) incoming.get(e.to)!.push(e.from);
    });

    const depthMemo = new Map<string, number>();
    const getDepth = (id: string, visiting = new Set<string>()): number => {
      if (depthMemo.has(id)) return depthMemo.get(id)!;
      if (visiting.has(id)) return 0;
      visiting.add(id);
      const parents = incoming.get(id) ?? [];
      const d =
        parents.length === 0
          ? 0
          : Math.max(...parents.map((p) => getDepth(p, visiting))) + 1;
      depthMemo.set(id, d);
      return d;
    };

    const buckets = new Map<number, string[]>();
    nodes.forEach((n) => {
      const d = getDepth(n.id);
      const list = buckets.get(d) ?? [];
      list.push(n.id);
      buckets.set(d, list);
    });

    updateTask(activeTask.id, (t) => ({
      ...t,
      nodes: t.nodes.map((n) => {
        const d = depthMemo.get(n.id) ?? 0;
        const bucket = buckets.get(d) ?? [n.id];
        const row = bucket.indexOf(n.id);
        const y = bucket.length === 1 ? 110 : 36 + row * 172;
        const x = 36 + d * 290;
        return { ...n, x, y };
      }),
    }));
    setCanvasZoom(1);
    pushToast("info", "Tuval düğümleri otomatik hizalandı.");
  }

  // Node drag on 10px snap grid (and click-to-connect in linking mode)
  function startNodeDrag(e: React.PointerEvent, nodeId: string) {
    if (e.button !== 0 || !activeTask) return;
    if (linkingFromNodeId) {
      e.stopPropagation();
      connectNodes(linkingFromNodeId, nodeId);
      return;
    }
    const taskId = activeTask.id;
    const node = activeTask.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = node.x;
    const origY = node.y;
    const zoom = canvasZoom || 1;
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / zoom;
      const dy = (ev.clientY - startY) / zoom;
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
        const clicked = activeTask.nodes.find((n) => n.id === nodeId);
        if (clicked && isChatTrigger(clicked)) {
          setShowChatPanel(true);
          window.setTimeout(() => chatInputRef.current?.focus(), 30);
          updateTask(taskId, (t) => ({ ...t, selectedNodeId: nodeId }));
          return;
        }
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
  const activeNode = activeTask
    ? (activeTask.nodes.find((n) => n.id === activeTask.activeTab && !isChatTrigger(n)) ??
      activeTask.nodes.find((n) => n.id === activeTask.selectedNodeId && !isChatTrigger(n)) ??
      activeTask.nodes.find((n) => !isChatTrigger(n)) ??
      null)
    : null;
  const activeStep =
    activeNode?.stepIndex !== undefined && activeTask?.plan
      ? activeTask.plan.steps[activeNode.stepIndex] ?? null
      : null;
  const activeProject = activeTask?.projectId
    ? projects.find((p) => p.id === activeTask.projectId) ?? null
    : null;
  const activeNodeHasPeer = Boolean(
    activeTask &&
      activeNode &&
      !isChatTrigger(activeNode) &&
      !isManagerNode(activeNode) &&
      activeTask.edges.some(
        (e) =>
          (e.to === activeNode.id || e.from === activeNode.id) &&
          activeTask.nodes.some(
            (n) =>
              n.id === (e.to === activeNode.id ? e.from : e.to) &&
              !isChatTrigger(n) &&
              !isManagerNode(n),
          ),
      ),
  );

  const canvasDimensions = useMemo(() => {
    const nodes = activeTask?.nodes ?? [];
    const maxX = nodes.reduce((acc, n) => Math.max(acc, n.x + NODE_W), 1100);
    const maxY = nodes.reduce((acc, n) => Math.max(acc, n.y + NODE_H), 600);
    return {
      width: Math.max(1600, maxX + 420),
      height: Math.max(920, maxY + 320),
    };
  }, [activeTask?.nodes]);

  return (
    <div
      className={`studio-root${isResizing ? " is-resizing" : ""}${isResizingChat ? " is-resizing-x" : ""}`}
    >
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
              <select
                className="studio-select orchestrator-model-select"
                value={activeTask?.orchestratorModelKey ?? "auto"}
                disabled={Boolean(runningTaskId) || planning}
                title="Orkestrasyon modeli"
                onChange={(e) =>
                  activeTask &&
                  updateTask(activeTask.id, (t) => ({ ...t, orchestratorModelKey: e.target.value }))
                }
              >
                <option value="auto">
                  Auto · {resolveAutoManagerLabel(orchestratorSettings, modelOptions)}
                </option>
                {modelOptions.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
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
              <button
                type="button"
                className={showChatPanel ? "studio-btn active" : "studio-btn"}
                title="Görev Sohbeti panelini aç / kapat"
                onClick={() => setShowChatPanel((v) => !v)}
              >
                💬 Görev Sohbeti ({activeTask?.chatMessages.length ?? 0})
              </button>
              {runningTaskId ? (
                <button
                  type="button"
                  className="studio-btn danger-btn"
                  onClick={() => void handleStopRun()}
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
              <button
                type="button"
                className="icon-btn"
                title="Klavye Kısayolları (Ctrl+/)"
                onClick={() => setShortcutsOpen(true)}
              >
                ?
              </button>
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
              <div className="task-search-wrap">
                <input
                  className="task-search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Görev veya sohbet ara..."
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="task-search-clear"
                    title="Aramayı temizle"
                    onClick={() => setSearchQuery("")}
                  >
                    ×
                  </button>
                )}
              </div>
            </div>

            <div className="project-bar">
              <span className="small muted" style={{ fontWeight: 600 }}>
                Projeler &amp; Görevler
              </span>
              <button
                type="button"
                className="node-mini-btn"
                onClick={() => setCreatingProject((v) => !v)}
              >
                {creatingProject ? "İptal" : "+ Proje"}
              </button>
            </div>

            {creatingProject && (
              <div className="project-create-box">
                <input
                  className="task-search"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="Proje adı (örn. Ödeme API)..."
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleCreateProject();
                  }}
                />
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <div style={{ display: "flex", gap: 5 }}>
                    {PROJECT_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        aria-label={`Renk ${c}`}
                        onClick={() => setNewProjectColor(c)}
                        style={{
                          width: 16,
                          height: 16,
                          borderRadius: 4,
                          border: newProjectColor === c ? "2px solid #ffffff" : "1px solid #334155",
                          background: c,
                          cursor: "pointer",
                        }}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    className="studio-btn primary"
                    style={{ padding: "3px 9px", fontSize: 11 }}
                    disabled={!newProjectName.trim()}
                    onClick={() => void handleCreateProject()}
                  >
                    Oluştur
                  </button>
                </div>
              </div>
            )}

            <div className="task-list">
              {projects.map((proj) => {
                const projTasks = filteredTasks.filter((t) => t.projectId === proj.id);
                const collapsed = Boolean(collapsedProjects[proj.id]);
                return (
                  <div key={proj.id} className="project-group">
                    <div
                      className="project-flag-head"
                      onClick={() =>
                        setCollapsedProjects((prev) => ({ ...prev, [proj.id]: !prev[proj.id] }))
                      }
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setSessionMenu(null);
                        setNodeMenu(null);
                        setProjectMenu({ x: e.clientX, y: e.clientY, projectId: proj.id });
                      }}
                    >
                      <div className="project-flag-left">
                        <span className="muted" style={{ fontSize: 10 }}>
                          {collapsed ? "▸" : "▾"}
                        </span>
                        <span className="project-flag-dot" style={{ background: proj.color }} />
                        <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {proj.name}
                        </strong>
                        <span className="muted" style={{ fontSize: 10 }}>({projTasks.length})</span>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        <button
                          type="button"
                          className="node-mini-btn"
                          title="Bu projede yeni görev başlat"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleCreateTaskInProject(proj.id);
                          }}
                        >
                          +
                        </button>
                        <button
                          type="button"
                          className="project-flag-badge"
                          title="Proje karar hafızasını görüntüle"
                          onClick={(e) => {
                            e.stopPropagation();
                            void openProjectDecisions(proj);
                          }}
                        >
                          {proj.decisionCount} karar
                        </button>
                      </div>
                    </div>
                    {!collapsed &&
                      projTasks.map((t) => {
                        const isActive = !secondaryView && t.id === activeTask?.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            className={isActive ? "task-item active" : "task-item"}
                            onClick={() => openSession(t.id)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setSessionMenu({ x: e.clientX, y: e.clientY, taskId: t.id });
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
                  </div>
                );
              })}

              {(() => {
                const ungrouped = filteredTasks.filter(
                  (t) => !t.projectId || !projects.some((p) => p.id === t.projectId),
                );
                if (ungrouped.length === 0) return null;
                return (
                  <div className="project-group">
                    {projects.length > 0 && (
                      <div className="small muted" style={{ padding: "4px 6px", fontSize: 10.5 }}>
                        Projesiz Görevler ({ungrouped.length})
                      </div>
                    )}
                    {ungrouped.map((t) => {
                      const isActive = !secondaryView && t.id === activeTask?.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className={isActive ? "task-item active" : "task-item"}
                          onClick={() => openSession(t.id)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setSessionMenu({ x: e.clientX, y: e.clientY, taskId: t.id });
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
                  </div>
                );
              })()}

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
              <button
                type="button"
                className={secondaryView === "rag" ? "sidebar-mini-btn active" : "sidebar-mini-btn"}
                onClick={() => onChangeSecondaryView(secondaryView === "rag" ? null : "rag")}
              >
                RAG
              </button>
              <button
                type="button"
                className={secondaryView === "assistant" ? "sidebar-mini-btn active" : "sidebar-mini-btn"}
                onClick={() => onChangeSecondaryView(secondaryView === "assistant" ? null : "assistant")}
              >
                Asistan
              </button>
              <button
                type="button"
                className={secondaryView === "security" ? "sidebar-mini-btn active" : "sidebar-mini-btn"}
                onClick={() => onChangeSecondaryView(secondaryView === "security" ? null : "security")}
              >
                Güvenlik
              </button>
              <button
                type="button"
                className="sidebar-mini-btn"
                title="Hızlı Görev Penceresi (Ctrl+K)"
                onClick={() => setQuickTaskOpen(true)}
              >
                Ctrl+K
              </button>
              <NotificationCenter />
            </div>

            <div className="sidebar-footer">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span>
                  {tasks.length} görev ({activeCount} aktif)
                </span>
                <span className="runtime-pill" title={isDesktop ? "Tauri Masaüstü Uygulaması" : "Web Tarayıcı Arayüzü"}>
                  {isDesktop ? "Masaüstü" : "Web"}
                </span>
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
          <div className="studio-workspace-split">
          <div ref={workspaceRef} className="studio-center-col">
            {/* TOP: CANVAS AREA */}
            <div className="canvas-area">
              {linkingFromNodeId && (
                <div className="canvas-link-banner">
                  <span>
                    🔗 Bağlantı modu: Hedef ajana tıklayın
                  </span>
                  <button
                    type="button"
                    className="node-mini-btn"
                    onClick={() => setLinkingFromNodeId(null)}
                  >
                    İptal (Esc)
                  </button>
                </div>
              )}
              {paletteOpen && (
                <div className="node-palette">
                  <div className="palette-head">
                    <span>Ajan Paleti ({agents.length})</span>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setPaletteOpen(false)}
                    >
                      ×
                    </button>
                  </div>
                  {agents.map((ag, idx) => (
                    <button
                      key={ag.id}
                      type="button"
                      className="palette-btn"
                      onClick={() => addAgentFromPalette(ag, idx)}
                    >
                      <span className="node-color-dot" style={{ background: colorForAgent(ag.id, idx) }} />
                      <div style={{ minWidth: 0, textAlign: "left" }}>
                        <div style={{ fontSize: 12, fontWeight: 600 }}>{ag.name}</div>
                        <div style={{ fontSize: 11, color: "#8b9bb4" }}>
                          {ag.role} · {ag.model ?? "Auto"}
                        </div>
                      </div>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="studio-btn"
                    style={{ marginTop: 6, width: "100%", fontSize: 11 }}
                    onClick={() => {
                      setPaletteOpen(false);
                      onChangeSecondaryView("agents");
                    }}
                  >
                    ⚙ Ajanları ve Kuralları Yönet
                  </button>
                  <div className="palette-tip">
                    Sağ tıkla: tekil çalıştır, bağla, düzeltme turu veya sil.
                  </div>
                </div>
              )}

              <div
                ref={canvasScrollRef}
                className={isPanningCanvas ? "dot-grid-scroll is-panning" : "dot-grid-scroll"}
                onWheel={handleCanvasWheel}
                onPointerDown={handleCanvasPointerDown}
              >
                <div
                  className="grid-canvas-inner"
                  style={{
                    width: canvasDimensions.width,
                    height: canvasDimensions.height,
                    transform: `scale(${canvasZoom})`,
                    transformOrigin: "0 0",
                  }}
                >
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
                    const isLinkSource = linkingFromNodeId === node.id;
                    const isLinkTarget = Boolean(linkingFromNodeId && linkingFromNodeId !== node.id);
                    return (
                      <div
                        key={node.id}
                        className={`node-card grid-node ${isSelected ? "selected" : ""} ${
                          isLinkSource ? "linking-source" : isLinkTarget ? "linking-target" : ""
                        } ${
                          node.status === "running"
                            ? "running"
                            : node.status === "waiting"
                              ? "waiting"
                              : node.status === "stopped"
                                ? "stopped"
                                : ""
                        }`}
                        style={{ left: node.x, top: node.y }}
                        onPointerDown={(e) => startNodeDrag(e, node.id)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setNodeMenu({ x: e.clientX, y: e.clientY, nodeId: node.id });
                        }}
                      >
                        <div className="node-head">
                          <div className="node-title-wrap">
                            <span className="node-color-dot" style={{ background: node.color }} />
                            <span className="node-name" title={node.name}>{node.name}</span>
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                            {!isChatTrigger(node) && (
                              <button
                                type="button"
                                className="node-mini-btn"
                                title="Başka ajana bağla"
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setLinkingFromNodeId((cur) => (cur === node.id ? null : node.id));
                                }}
                              >
                                🔗
                              </button>
                            )}
                            {node.status === "running" &&
                              node.stepIndex !== undefined &&
                              activeRunId && (
                                <button
                                  type="button"
                                  className="node-stop-btn"
                                  title="Bu ajanı durdur"
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleStopStep(node.stepIndex!);
                                  }}
                                >
                                  ■
                                </button>
                              )}
                          </div>
                        </div>
                        <div className="node-mid">
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {node.role}
                          </span>
                          <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                            <span className="node-status-chip">
                              <span className={`status-dot ${node.status}`} />
                              <span>{statusLabel(node.status)}</span>
                            </span>
                            {node.duration !== "—" && (
                              <span className="node-duration">{node.duration}</span>
                            )}
                          </div>
                        </div>
                        <div className="node-preview" title={getNodePreview(node)}>
                          {getNodePreview(node)}
                        </div>
                        <div className="node-foot">
                          <span className="node-model" title={node.model}>
                            {node.model}
                          </span>
                          {isChatTrigger(node) ? (
                            <span className="node-open-hint open">Sohbet →</span>
                          ) : (
                            <span className="node-counts">
                              {node.messages.length} mesaj · {node.steps.length} adım
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="canvas-hint-pill">
                  <strong style={{ color: "#e6edf3" }}>{activeTask?.title}</strong>
                  <span style={{ opacity: 0.4 }}>|</span>
                  <span>
                    {error ? `Hata: ${error}` : "Boş alanı sürükleyerek kaydırın · Ctrl+Tekerlek: yakınlaştır"}
                  </span>
                </div>
              </div>

              <div className="canvas-controls" aria-label="Tuval kontrolleri">
                <button
                  type="button"
                  className="canvas-ctrl-btn"
                  title="Uzaklaştır"
                  onClick={() => adjustZoom(-0.1)}
                >
                  −
                </button>
                <button
                  type="button"
                  className="canvas-ctrl-btn"
                  title="Yakınlaştırmayı sıfırla (%100)"
                  onClick={() => setCanvasZoom(1)}
                >
                  {Math.round(canvasZoom * 100)}%
                </button>
                <button
                  type="button"
                  className="canvas-ctrl-btn"
                  title="Yakınlaştır"
                  onClick={() => adjustZoom(0.1)}
                >
                  +
                </button>
                <span className="canvas-ctrl-sep" />
                <button
                  type="button"
                  className="canvas-ctrl-btn"
                  title="Düğümleri düzenli olarak hizala"
                  onClick={autoLayoutNodes}
                >
                  ⊞ Hizala
                </button>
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

            {/* BOTTOM RESIZABLE AGENT INSPECTOR DRAWER */}
            <section
              className="bottom-drawer"
              style={{ height: drawerCollapsed ? 38 : drawerHeight }}
            >
              <div className="drawer-tabbar">
                <div className="drawer-tabs">
                  {(activeTask?.openTabs ?? []).map((id) => {
                    const node = activeTask?.nodes.find((n) => n.id === id);
                    if (!node || !activeTask || isChatTrigger(node)) return null;
                    return (
                      <div
                        key={id}
                        className={activeNode?.id === id ? "drawer-tab active" : "drawer-tab"}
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
                                    ? nextTabs[nextTabs.length - 1] ?? ""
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
                  {(activeTask?.openTabs ?? []).length === 0 && (
                    <span className="small muted" style={{ padding: "0 10px", alignSelf: "center" }}>
                      Ajan incelemek için gridde bir düğüme tıklayın
                    </span>
                  )}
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
                activeNode ? (
                  <>
                    <div className="inspector-subbar">
                      <div className="node-title-wrap">
                        <span className="node-color-dot" style={{ background: activeNode.color }} />
                        <strong className="small">{activeNode.name}</strong>
                        <span className="small muted">• {activeNode.model}</span>
                        <span className={`status-dot ${activeNode.status}`} />
                        <span className="small muted">{statusLabel(activeNode.status)}</span>
                        {activeNode.status === "running" &&
                          activeNode.stepIndex !== undefined &&
                          activeRunId && (
                            <button
                              type="button"
                              className="studio-btn danger-btn"
                              style={{ padding: "2px 8px", fontSize: 11 }}
                              onClick={() => void handleStopStep(activeNode.stepIndex!)}
                            >
                              ■ Ajanı Durdur
                            </button>
                          )}
                        {singleRunningNodeId === activeNode.id && (
                          <button
                            type="button"
                            className="studio-btn danger-btn"
                            style={{ padding: "2px 8px", fontSize: 11 }}
                            onClick={() => singleAbortRef.current?.abort()}
                          >
                            ■ Durdur
                          </button>
                        )}
                      </div>
                      <div className="subtab-group">
                        {(["messages", "details", "steps", "json"] as const).map((sub) => (
                          <button
                            key={sub}
                            type="button"
                            className={activeTask.detailSubTab === sub ? "subtab-btn active" : "subtab-btn"}
                            onClick={() =>
                              updateTask(activeTask.id, (t) => ({ ...t, detailSubTab: sub }))
                            }
                          >
                            {sub === "messages"
                              ? `Konuşma (${activeNode.messages.length})`
                              : sub === "details"
                                ? "Ayarlar"
                                : sub === "steps"
                                  ? `Adımlar (${activeNode.steps.length})`
                                  : "Ham Veri"}
                          </button>
                        ))}
                      </div>
                    </div>

                    {!isChatTrigger(activeNode) && !isManagerNode(activeNode) && (
                      <div className="single-run-bar">
                        <input
                          className="single-run-input"
                          value={singleRunPrompt}
                          onChange={(e) => setSingleRunPrompt(e.target.value)}
                          placeholder="Tekil çalıştırma talimatı (boş bırakılırsa bağlı üst ajanın çıktısını işler)..."
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void runSingleCanvasNode(activeNode.id);
                          }}
                        />
                        <button
                          type="button"
                          className="studio-btn primary"
                          style={{ padding: "4px 10px", fontSize: 11 }}
                          disabled={Boolean(runningTaskId) || Boolean(singleRunningNodeId)}
                          onClick={() => void runSingleCanvasNode(activeNode.id)}
                        >
                          {singleRunningNodeId === activeNode.id ? "Çalışıyor…" : "▶ Tekil Çalıştır"}
                        </button>
                        {activeNodeHasPeer && getLatestNodeOutput(activeNode) && (
                          <button
                            type="button"
                            className="studio-btn"
                            style={{ padding: "4px 10px", fontSize: 11 }}
                            disabled={Boolean(runningTaskId) || Boolean(singleRunningNodeId)}
                            title="Bu ajanın bulgularını bağlı ajana gönderip düzeltme turu başlat"
                            onClick={() => void runFeedbackFixRound(activeNode.id)}
                          >
                            ↻ Bağlı Ajana Düzeltme Turu
                          </button>
                        )}
                      </div>
                    )}

                    <div className="inspector-body">
                      {activeTask.detailSubTab === "details" ? (
                        <div className="agent-details">
                          <div className="agent-section-card">
                            <span className="agent-section-title">Temel Bilgiler</span>
                            <div className="agent-details-grid">
                              <label className="small">
                                Ad
                                <input
                                  value={activeNode.name}
                                  disabled={Boolean(runningTaskId)}
                                  onChange={(e) =>
                                    updateTask(activeTask.id, (t) => ({
                                      ...t,
                                      nodes: t.nodes.map((n) =>
                                        n.id === activeNode.id ? { ...n, name: e.target.value } : n,
                                      ),
                                    }))
                                  }
                                />
                              </label>
                              <label className="small">
                                Rol
                                <input
                                  value={activeNode.role}
                                  disabled={Boolean(runningTaskId)}
                                  onChange={(e) =>
                                    updateTask(activeTask.id, (t) => ({
                                      ...t,
                                      nodes: t.nodes.map((n) =>
                                        n.id === activeNode.id ? { ...n, role: e.target.value } : n,
                                      ),
                                    }))
                                  }
                                />
                              </label>
                            </div>
                            <label className="small">
                              Sistem talimatı
                              <textarea
                                rows={3}
                                value={activeNode.systemPrompt}
                                disabled={Boolean(runningTaskId)}
                                onChange={(e) =>
                                  updateTask(activeTask.id, (t) => ({
                                    ...t,
                                    nodes: t.nodes.map((n) =>
                                      n.id === activeNode.id ? { ...n, systemPrompt: e.target.value } : n,
                                    ),
                                  }))
                                }
                              />
                            </label>
                          </div>

                          {isManagerNode(activeNode) && (
                            <div className="agent-section-card">
                              <span className="agent-section-title">Yönetici Modeli</span>
                              <p className="small muted">
                                Sonraki planlama adımları seçtiğiniz modele göre yürütülür.
                              </p>
                              <select
                                className="studio-select"
                                value={activeTask.orchestratorModelKey}
                                disabled={Boolean(runningTaskId) || planning}
                                onChange={(e) => {
                                  const key = e.target.value;
                                  const label =
                                    key === "auto"
                                      ? `Auto · ${resolveAutoManagerLabel(orchestratorSettings, modelOptions)}`
                                      : (modelOptions.find((o) => o.key === key)?.label ?? key);
                                  updateTask(activeTask.id, (t) => ({
                                    ...t,
                                    orchestratorModelKey: key,
                                    nodes: t.nodes.map((n) =>
                                      n.id === activeNode.id ? { ...n, model: label } : n,
                                    ),
                                  }));
                                }}
                              >
                                <option value="auto">
                                  Auto · {resolveAutoManagerLabel(orchestratorSettings, modelOptions)}
                                </option>
                                {modelOptions.map((option) => (
                                  <option key={option.key} value={option.key}>
                                    {option.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}

                          {activeStep && activeNode.stepIndex !== undefined && (
                            <div className="agent-section-card">
                              <span className="agent-section-title">Model ve Hedef</span>
                              <div className="override-box">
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
                                        value={
                                          !activeStep.model || activeStep.model === "auto"
                                            ? "auto"
                                            : activeStep.model
                                        }
                                        disabled={Boolean(runningTaskId)}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          updatePlannedStep(activeNode.stepIndex!, {
                                            model: val === "auto" ? null : val,
                                            targetLabel:
                                              val === "auto"
                                                ? `${tool.name} · Auto`
                                                : `${tool.name} · ${val}`,
                                          });
                                        }}
                                      >
                                        <option value="auto">
                                          Auto · {tool.models[0]}
                                        </option>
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
                                <>
                                  <select
                                    className="studio-select"
                                    value={activeStep.targetId}
                                    disabled={Boolean(runningTaskId)}
                                    onChange={(e) => {
                                      const ag = agents.find((a) => a.id === e.target.value);
                                      updatePlannedStep(activeNode.stepIndex!, {
                                        targetId: e.target.value,
                                        providerId: ag?.providerId ?? activeStep.providerId,
                                        model: ag?.model ?? activeStep.model,
                                        targetLabel: `${ag?.name ?? e.target.value} · ${ag?.model ?? activeStep.model ?? "Auto"}`,
                                      });
                                    }}
                                  >
                                    {agents.map((a) => (
                                      <option key={a.id} value={a.id}>
                                        {a.name} · {a.role}
                                      </option>
                                    ))}
                                  </select>
                                  <select
                                    className="studio-select"
                                    value={
                                      activeStep.providerId &&
                                      activeStep.model &&
                                      activeStep.model !== "auto"
                                        ? `${activeStep.providerId}|${activeStep.model}`
                                        : "auto"
                                    }
                                    disabled={Boolean(runningTaskId) || modelOptions.length === 0}
                                    onChange={(e) => {
                                      const ag = agents.find((a) => a.id === activeStep.targetId);
                                      if (e.target.value === "auto") {
                                        updatePlannedStep(activeNode.stepIndex!, {
                                          providerId: null,
                                          model: null,
                                          targetLabel: `${ag?.name ?? activeStep.targetId} · Auto`,
                                        });
                                        return;
                                      }
                                      const opt = modelOptions.find((o) => o.key === e.target.value);
                                      if (!opt) return;
                                      updatePlannedStep(activeNode.stepIndex!, {
                                        providerId: opt.providerId,
                                        model: opt.model,
                                        targetLabel: `${ag?.name ?? activeStep.targetId} · ${opt.model}`,
                                      });
                                    }}
                                  >
                                    <option value="auto">
                                      Auto · {resolveAutoManagerLabel(orchestratorSettings, modelOptions)}
                                    </option>
                                    {modelOptions.map((o) => (
                                      <option key={o.key} value={o.key}>
                                        {o.label}
                                      </option>
                                    ))}
                                  </select>
                                </>
                              )}
                              {activeStep.targetType === "model" && (
                                <select
                                  className="studio-select"
                                  value={
                                    activeStep.providerId &&
                                    activeStep.model &&
                                    activeStep.model !== "auto" &&
                                    activeStep.targetId !== "auto"
                                      ? `${activeStep.providerId}|${activeStep.model}`
                                      : "auto"
                                  }
                                  disabled={Boolean(runningTaskId)}
                                  onChange={(e) => {
                                    if (e.target.value === "auto") {
                                      updatePlannedStep(activeNode.stepIndex!, {
                                        targetId: "auto",
                                        providerId: null,
                                        model: null,
                                        targetLabel: `Auto · ${resolveAutoManagerLabel(orchestratorSettings, modelOptions)}`,
                                      });
                                      return;
                                    }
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
                                  <option value="auto">
                                    Auto · {resolveAutoManagerLabel(orchestratorSettings, modelOptions)}
                                  </option>
                                  {modelOptions.map((o) => (
                                    <option key={o.key} value={o.key}>
                                      {o.label}
                                    </option>
                                  ))}
                                </select>
                              )}
                              </div>
                            </div>
                          )}

                          {!isManagerNode(activeNode) && activeNode.stepIndex === undefined && (
                            <div className="agent-section-card">
                              <span className="agent-section-title">Model</span>
                              <select
                                className="studio-select"
                                value={
                                  activeNode.model.startsWith("Auto")
                                    ? "auto"
                                    : (modelOptions.find((o) => o.label === activeNode.model)?.key ??
                                      activeNode.model)
                                }
                                disabled={Boolean(runningTaskId)}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  const nextModel =
                                    val === "auto"
                                      ? `Auto · ${resolveAutoManagerLabel(orchestratorSettings, modelOptions)}`
                                      : (modelOptions.find((o) => o.key === val)?.label ?? val);
                                  updateTask(activeTask.id, (t) => ({
                                    ...t,
                                    nodes: t.nodes.map((n) =>
                                      n.id === activeNode.id ? { ...n, model: nextModel } : n,
                                    ),
                                  }));
                                }}
                              >
                                <option value="auto">
                                  Auto · {resolveAutoManagerLabel(orchestratorSettings, modelOptions)}
                                </option>
                                {!activeNode.model.startsWith("Auto") &&
                                  !modelOptions.some((o) => o.label === activeNode.model) && (
                                    <option value={activeNode.model}>{activeNode.model}</option>
                                  )}
                                {modelOptions.map((o) => (
                                  <option key={o.key} value={o.key}>
                                    {o.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>
                      ) : activeTask.detailSubTab === "messages" ? (
                        <>
                          {activeNode.messages.length === 0 ? (
                            <div className="small muted" style={{ textAlign: "center", padding: 16 }}>
                              Bu ajan için henüz mesaj yok.
                            </div>
                          ) : (
                            activeNode.messages.map((m, idx) => (
                            <div key={idx} className={`msg-card ${m.type}`}>
                              <div className="msg-meta">
                                <span>
                                  <strong>{m.from}</strong> → <strong>{m.to}</strong>
                                </span>
                                <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                                  <span>
                                    {m.type === "thought"
                                      ? "İç Düşünce"
                                      : m.type === "handoff"
                                        ? "Ajan Devri"
                                        : m.type === "input"
                                          ? "Gelen"
                                          : "Çıktı"}{" "}
                                    · {m.time}
                                  </span>
                                  {m.text && (
                                    <button
                                      type="button"
                                      className="copy-mini-btn"
                                      title="Metni kopyala"
                                      onClick={() => void copyText(`node-msg-${activeNode.id}-${idx}`, m.text)}
                                    >
                                      {copiedKey === `node-msg-${activeNode.id}-${idx}` ? "✓" : "Kopyala"}
                                    </button>
                                  )}
                                </span>
                              </div>
                              <p className="msg-text">{m.text || "…"}</p>
                            </div>
                            ))
                          )}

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
                        <div className="json-box-wrap">
                          <button
                            type="button"
                            className="copy-mini-btn json-copy-btn"
                            title="JSON kopyala"
                            onClick={() =>
                              void copyText(
                                `json-${activeNode.id}`,
                                JSON.stringify(activeNode.jsonOutput, null, 2),
                              )
                            }
                          >
                            {copiedKey === `json-${activeNode.id}` ? "Kopyalandı ✓" : "Kopyala"}
                          </button>
                          <pre className="json-box">
                            {JSON.stringify(activeNode.jsonOutput, null, 2)}
                          </pre>
                        </div>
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

          {/* DEDICATED RESIZABLE RIGHT-HAND GÖREV SOHBETİ PANEL */}
          {showChatPanel && activeTask && (
            <>
              <div
                className={isResizingChat ? "chat-resize-handle resizing" : "chat-resize-handle"}
                title="Sohbet paneli genişliğini ayarlamak için sürükleyin (çift tıkla: varsayılan)"
                onPointerDown={handleChatResizePointerDown}
                onDoubleClick={() => setChatPanelWidth(390)}
              >
                <div className="chat-resize-pill" />
              </div>
              <aside className="task-chat-panel" style={{ width: chatPanelWidth }}>
              <div className="task-chat-panel-head">
                <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                  <strong className="small">💬 Görev Sohbeti</strong>
                  <span className="pill-tag">{activeTask.chatMessages.length}</span>
                  <button
                    type="button"
                    className="studio-btn"
                    style={{ fontSize: 10, padding: "2px 6px" }}
                    title="Sohbeti ve ajan çıktılarını Markdown (.md) olarak dışa aktar"
                    onClick={() => void handleExportActiveTask()}
                  >
                    ↓ MD
                  </button>
                  {exportNotice && (
                    <span className="small" style={{ color: "#34d399", fontSize: 10 }}>
                      {exportNotice}
                    </span>
                  )}
                  {activeProject && (
                    <button
                      type="button"
                      className="project-flag-badge"
                      title="Proje karar hafızasını aç"
                      onClick={() => void openProjectDecisions(activeProject)}
                      style={{ borderColor: activeProject.color }}
                    >
                      🏷 {activeProject.name}
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  title="Paneli Gizle"
                  onClick={() => setShowChatPanel(false)}
                >
                  ×
                </button>
              </div>

              <div className="task-chat-messages">
                {activeTask.chatMessages.map((m, idx) => (
                  <div key={idx} className={`chat-row ${m.role}`}>
                    <div className={`chat-bubble ${m.role}`}>
                      <div className="chat-bubble-meta">
                        <strong>{m.sender}</strong>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <span>{m.time}</span>
                          {m.text && (
                            <button
                              type="button"
                              className="copy-mini-btn"
                              title="Mesajı kopyala"
                              onClick={() => void copyText(`chat-${activeTask.id}-${idx}`, m.text)}
                            >
                              {copiedKey === `chat-${activeTask.id}-${idx}` ? "✓" : "Kopyala"}
                            </button>
                          )}
                        </span>
                      </div>
                      <div style={{ whiteSpace: "pre-wrap" }}>{m.text}</div>
                      {m.sources && m.sources.length > 0 && (
                        <div className="rag-source-list">
                          {m.sources
                            .filter((source) => source.kind === "file")
                            .map((source, sourceIdx) => (
                              <span key={`${source.path}-${sourceIdx}`} className="rag-source-chip" title={source.snippet}>
                                {source.path}
                                {source.startLine ? `:${source.startLine}-${source.endLine}` : ""}
                              </span>
                            ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}

                {activeTask.chatMessages.length <= 1 && !activeTask.plan && !runningTaskId && (
                  <div className="quick-prompts">
                    <span className="quick-prompts-label">Hızlı başlangıç önerileri</span>
                    {QUICK_PROMPTS.map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        className="quick-prompt-chip"
                        onClick={() => {
                          setChatInput(suggestion);
                          window.setTimeout(() => chatInputRef.current?.focus(), 20);
                        }}
                      >
                        ✦ {suggestion}
                      </button>
                    ))}
                  </div>
                )}

                <div ref={chatMessagesEndRef} />
              </div>

              <form
                className="task-chat-panel-composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runActiveTask();
                }}
              >
                <textarea
                  ref={chatInputRef}
                  rows={1}
                  className="chat-composer-textarea"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      if (chatInput.trim() || activeTask.plan) {
                        void runActiveTask();
                      }
                    }
                  }}
                  placeholder={
                    runningTaskId === activeTask.id
                      ? "Çalışan akışa müdahale / yeni yönlendirme yazın..."
                      : activeTask.status === "stopped"
                        ? "Yönetici ajanın değerlendirip devam etmesi için yönlendirme yazın..."
                        : "Bu görevdeki ajanlara yeni talimat yazın..."
                  }
                />
                <div className="task-chat-panel-composer-row">
                  <WorkspacePicker
                    compact
                    value={workspaceDir}
                    disabled={Boolean(runningTaskId)}
                    onChange={onWorkspaceChange}
                  />
                  <label className="rag-toggle" title="Yanıtları seçilen klasör ve kısa belleğe göre üret">
                    <input
                      type="checkbox"
                      checked={ragEnabled}
                      disabled={Boolean(runningTaskId)}
                      onChange={(e) => setRagEnabled(e.target.checked)}
                    />
                    Bu klasöre göre yanıtla
                  </label>
                </div>
                <div className="task-chat-panel-composer-row" style={{ justifyContent: "flex-end" }}>
                  <span className="composer-hint">Enter: gönder · Shift+Enter: satır</span>
                  <button
                    type="button"
                    className="studio-btn"
                    disabled={!chatInput.trim() || planning || Boolean(runningTaskId)}
                    onClick={() => void planActiveTask(chatInput)}
                  >
                    {planning ? "Planlanıyor…" : "Planla"}
                  </button>
                  {runningTaskId === activeTask.id ? (
                    <button
                      type="submit"
                      className="studio-btn primary"
                      disabled={!chatInput.trim()}
                    >
                      Müdahale Et
                    </button>
                  ) : (
                    <button
                      type="submit"
                      className="studio-btn primary"
                      disabled={(!chatInput.trim() && !activeTask.plan) || Boolean(runningTaskId)}
                    >
                      {activeTask.status === "stopped" && chatInput.trim()
                        ? "Yöneticiyle Devam Et"
                        : "Gönder & Çalıştır"}
                    </button>
                  )}
                </div>
              </form>
            </aside>
            </>
          )}
          </div>
        )}
      </div>
      {projectMenu && (() => {
        const proj = projects.find((p) => p.id === projectMenu.projectId);
        if (!proj) return null;
        const collapsed = Boolean(collapsedProjects[proj.id]);
        const colors = ["#3b82f6", "#10b981", "#f59e0b", "#ec4899", "#8b5cf6", "#06b6d4", "#ef4444"];
        return (
          <div
            className="session-context-menu"
            style={{ left: projectMenu.x, top: projectMenu.y }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="context-menu-label">{proj.name}</div>
            <button type="button" onClick={() => handleCreateTaskInProject(proj.id)}>
              + Bu projede yeni görev
            </button>
            <button
              type="button"
              onClick={() => {
                setCollapsedProjects((prev) => ({ ...prev, [proj.id]: !prev[proj.id] }));
                setProjectMenu(null);
              }}
            >
              {collapsed ? "Genişlet" : "Daralt"}
            </button>
            <button
              type="button"
              onClick={() => {
                setProjectMenu(null);
                void openProjectDecisions(proj);
              }}
            >
              Karar hafızası ({proj.decisionCount})
            </button>
            <button type="button" onClick={() => void handleRenameProject(proj.id)}>
              Yeniden adlandır
            </button>
            <div className="context-menu-divider" />
            <div className="context-menu-label">Renk</div>
            <div style={{ display: "flex", gap: 6, padding: "4px 10px 6px" }}>
              {colors.map((c) => (
                <button
                  key={c}
                  type="button"
                  title={c}
                  onClick={() => void handleChangeProjectColor(proj.id, c)}
                  style={{
                    width: 16,
                    height: 16,
                    padding: 0,
                    minWidth: 16,
                    borderRadius: "50%",
                    background: c,
                    border: proj.color === c ? "2px solid #fff" : "1px solid rgba(255,255,255,0.25)",
                  }}
                />
              ))}
            </div>
            <div className="context-menu-divider" />
            <button
              type="button"
              className="danger"
              onClick={() => {
                setProjectMenu(null);
                handleDeleteProject(proj.id);
              }}
            >
              Projeyi sil
            </button>
          </div>
        );
      })()}

      {sessionMenu && (
        <div
          className="session-context-menu"
          style={{ left: sessionMenu.x, top: sessionMenu.y }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button type="button" onClick={() => openSession(sessionMenu.taskId)}>
            Aç
          </button>
          <button type="button" onClick={() => renameSession(sessionMenu.taskId)}>
            Yeniden adlandır
          </button>
          {projects.length > 0 && (
            <>
              <div className="context-menu-divider" />
              <div className="context-menu-label">Proje Bayrağı</div>
              <button
                type="button"
                onClick={() => assignTaskToProject(sessionMenu.taskId, null)}
              >
                Projesiz
              </button>
              {projects.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => assignTaskToProject(sessionMenu.taskId, p.id)}
                >
                  🏷 {p.name}
                </button>
              ))}
            </>
          )}
          <div className="context-menu-divider" />
          <button
            type="button"
            className="danger"
            onClick={() => deleteSession(sessionMenu.taskId)}
          >
            Sil
          </button>
        </div>
      )}

      {nodeMenu && activeTask && (() => {
        const menuNode = activeTask.nodes.find((n) => n.id === nodeMenu.nodeId);
        if (!menuNode) return null;
        const protectedNode = isChatTrigger(menuNode) || isManagerNode(menuNode);
        const hasOutput = Boolean(getLatestNodeOutput(menuNode));
        return (
          <div
            className="session-context-menu"
            style={{ left: nodeMenu.x, top: nodeMenu.y }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            {!protectedNode && (
              <button
                type="button"
                disabled={Boolean(runningTaskId) || Boolean(singleRunningNodeId)}
                onClick={() => void runSingleCanvasNode(menuNode.id)}
              >
                ▶ Tekil Çalıştır
              </button>
            )}
            {!isChatTrigger(menuNode) && (
              <button
                type="button"
                onClick={() => {
                  setLinkingFromNodeId(menuNode.id);
                  setNodeMenu(null);
                }}
              >
                🔗 Başka Ajana Bağla
              </button>
            )}
            {!protectedNode && hasOutput && (
              <button
                type="button"
                disabled={Boolean(runningTaskId) || Boolean(singleRunningNodeId)}
                onClick={() => {
                  setNodeMenu(null);
                  void runFeedbackFixRound(menuNode.id);
                }}
              >
                ↻ Bağlı Ajana Düzeltme Turu
              </button>
            )}
            {!isChatTrigger(menuNode) && (
              <button type="button" onClick={() => clearNodeEdges(menuNode.id)}>
                ✂ Çıkış Bağlantılarını Kaldır
              </button>
            )}
            {!protectedNode && (
              <>
                <div className="context-menu-divider" />
                <button
                  type="button"
                  className="danger"
                  onClick={() => deleteCanvasNode(menuNode.id)}
                >
                  🗑 Ajanı Sil
                </button>
              </>
            )}
          </div>
        );
      })()}

      {decisionsModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.6)",
            zIndex: 90,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
          }}
          onClick={() => setDecisionsModal(null)}
        >
          <div
            style={{
              width: "min(640px, 95vw)",
              maxHeight: "82vh",
              background: "#131a28",
              border: "1px solid #2b3a55",
              borderRadius: 12,
              padding: 16,
              display: "flex",
              flexDirection: "column",
              gap: 12,
              overflow: "hidden",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span
                  className="project-flag-dot"
                  style={{ background: decisionsModal.project.color, width: 12, height: 12 }}
                />
                <strong style={{ fontSize: 15 }}>
                  {decisionsModal.project.name} — Proje Karar Hafızası
                </strong>
              </div>
              <button type="button" className="icon-btn" onClick={() => setDecisionsModal(null)}>
                ×
              </button>
            </div>
            <p className="small muted" style={{ margin: 0 }}>
              Bu proje bayrağı altındaki tüm sohbetlerde ajanlar aşağıdaki kararları otomatik olarak görür ve dikkate alır.
            </p>
            <div style={{ display: "flex", gap: 6, flexDirection: "column" }}>
              <input
                className="single-run-input"
                value={newDecisionTitle}
                onChange={(e) => setNewDecisionTitle(e.target.value)}
                placeholder="Karar başlığı (örn. Auth API sözleşmesi)..."
              />
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  className="single-run-input"
                  value={newDecisionSummary}
                  onChange={(e) => setNewDecisionSummary(e.target.value)}
                  placeholder="Proje kararı / kural özeti..."
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleAddManualDecision();
                  }}
                />
                <button
                  type="button"
                  className="studio-btn primary"
                  disabled={!newDecisionSummary.trim()}
                  onClick={() => void handleAddManualDecision()}
                >
                  + Karar Ekle
                </button>
              </div>
            </div>
            <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
              {decisionsModal.decisions.length === 0 ? (
                <div className="small muted" style={{ padding: 14, textAlign: "center" }}>
                  Henüz kayıtlı proje kararı yok. Bu projede bir görev tamamladığınızda veya yukarıdan eklediğinizde burada görünür.
                </div>
              ) : (
                decisionsModal.decisions.map((d) => (
                  <div key={d.id} className="step-row-card">
                    <div style={{ flex: 1 }}>
                      <strong className="small">{d.title}</strong>
                      <div className="small muted" style={{ fontSize: 10.5, marginTop: 2 }}>
                        {d.createdAt}
                      </div>
                      <div className="small" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>
                        {d.summary}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="node-mini-btn"
                      title="Kararı sil"
                      onClick={() => void handleDeleteDecision(d.id)}
                    >
                      ×
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {dialog && (
        <div
          className="studio-modal-backdrop"
          onClick={() => setDialog(null)}
        >
          <div
            className="studio-modal-card"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            {dialog.kind === "rename-session" && (
              <form
                style={{ display: "flex", flexDirection: "column", gap: 12 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  confirmRenameSession(dialog.taskId, dialog.value);
                }}
              >
                <div className="studio-modal-head">
                  <strong style={{ fontSize: 15 }}>Oturumu Yeniden Adlandır</strong>
                  <button type="button" className="icon-btn" onClick={() => setDialog(null)}>
                    ×
                  </button>
                </div>
                <input
                  autoFocus
                  className="chat-composer-input"
                  value={dialog.value}
                  onChange={(e) =>
                    setDialog((cur) =>
                      cur && cur.kind === "rename-session"
                        ? { ...cur, value: e.target.value }
                        : cur,
                    )
                  }
                  placeholder="Yeni oturum adı..."
                />
                <div className="studio-modal-actions">
                  <button type="button" className="studio-btn" onClick={() => setDialog(null)}>
                    İptal
                  </button>
                  <button
                    type="submit"
                    className="studio-btn primary"
                    disabled={!dialog.value.trim()}
                  >
                    Kaydet
                  </button>
                </div>
              </form>
            )}

            {dialog.kind === "delete-session" && (
              <>
                <div className="studio-modal-head">
                  <strong style={{ fontSize: 15 }}>Oturumu Sil</strong>
                  <button type="button" className="icon-btn" onClick={() => setDialog(null)}>
                    ×
                  </button>
                </div>
                <p className="small muted">
                  &ldquo;{dialog.title}&rdquo; oturumu kalıcı olarak silinsin mi?
                </p>
                <div className="studio-modal-actions">
                  <button type="button" className="studio-btn" onClick={() => setDialog(null)}>
                    İptal
                  </button>
                  <button
                    type="button"
                    className="studio-btn danger-btn"
                    autoFocus
                    onClick={() => confirmDeleteSession(dialog.taskId)}
                  >
                    Oturumu Sil
                  </button>
                </div>
              </>
            )}

            {dialog.kind === "delete-project" && (
              <>
                <div className="studio-modal-head">
                  <strong style={{ fontSize: 15 }}>Projeyi Sil</strong>
                  <button type="button" className="icon-btn" onClick={() => setDialog(null)}>
                    ×
                  </button>
                </div>
                <p className="small muted">
                  &ldquo;{dialog.name}&rdquo; projesi silinsin mi? Altındaki sohbetler projesiz olarak korunur.
                </p>
                <div className="studio-modal-actions">
                  <button type="button" className="studio-btn" onClick={() => setDialog(null)}>
                    İptal
                  </button>
                  <button
                    type="button"
                    className="studio-btn danger-btn"
                    autoFocus
                    onClick={() => void confirmDeleteProject(dialog.projectId)}
                  >
                    Projeyi Sil
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {shortcutsOpen && (
        <div
          className="studio-modal-backdrop"
          onClick={() => setShortcutsOpen(false)}
        >
          <div
            className="studio-modal-card"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="studio-modal-head">
              <strong style={{ fontSize: 15 }}>Klavye Kısayolları</strong>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShortcutsOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="shortcut-list">
              <div className="shortcut-row">
                <span>Yeni görev / sohbet oluştur</span>
                <kbd className="shortcut-kbd">Ctrl + N</kbd>
              </div>
              <div className="shortcut-row">
                <span>Sol görev panelini aç / kapat</span>
                <kbd className="shortcut-kbd">Ctrl + B</kbd>
              </div>
              <div className="shortcut-row">
                <span>Alt ajan inceleyiciyi daralt / genişlet</span>
                <kbd className="shortcut-kbd">Ctrl + J</kbd>
              </div>
              <div className="shortcut-row">
                <span>Görev Sohbeti panelini aç / kapat</span>
                <kbd className="shortcut-kbd">Ctrl + \</kbd>
              </div>
              <div className="shortcut-row">
                <span>Tuvali yakınlaştır / uzaklaştır</span>
                <kbd className="shortcut-kbd">Ctrl + Tekerlek</kbd>
              </div>
              <div className="shortcut-row">
                <span>Sohbette yeni satır / gönder</span>
                <kbd className="shortcut-kbd">Shift + Enter / Enter</kbd>
              </div>
              <div className="shortcut-row">
                <span>Kısayollar penceresini aç / kapat</span>
                <kbd className="shortcut-kbd">Ctrl + /</kbd>
              </div>
              <div className="shortcut-row">
                <span>Pencereleri veya bağlantı modunu kapat</span>
                <kbd className="shortcut-kbd">Esc</kbd>
              </div>
            </div>
            <div className="studio-modal-actions">
              <button
                type="button"
                className="studio-btn primary"
                onClick={() => setShortcutsOpen(false)}
              >
                Tamam
              </button>
            </div>
          </div>
        </div>
      )}

      <QuickTaskModal
        open={quickTaskOpen}
        onClose={() => setQuickTaskOpen(false)}
        onLaunchTask={(prompt) => {
          onChangeSecondaryView(null);
          setChatInput(prompt);
          setShowChatPanel(true);
          window.setTimeout(() => chatInputRef.current?.focus(), 40);
        }}
        onNavigate={(view) => onChangeSecondaryView(view)}
      />

      {toasts.length > 0 && (
        <div className="toast-stack" aria-live="polite">
          {toasts.map((toast) => (
            <div key={toast.id} className={`toast-item ${toast.type}`}>
              <span>{toast.text}</span>
              <button
                type="button"
                className="tab-close"
                aria-label="Bildirimi kapat"
                onClick={() =>
                  setToasts((prev) => prev.filter((item) => item.id !== toast.id))
                }
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
