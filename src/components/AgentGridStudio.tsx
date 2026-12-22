import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  attachStudioSessionStream,
  cancelOrchestrationRun,
  cancelOrchestrationStep,
  createProject,
  createProjectDecision,
  deleteProject,
  deleteProjectDecision,
  deleteStudioSessionApi,
  ensureProjectForWorkspace,
  executePlan,
  exportStudioTaskMarkdown,
  fetchCapabilities,
  fetchPresets,
  fetchProjectDecisions,
  fetchProjects,
  fetchStudioSessionActiveRun,
  fetchStudioSessions,
  interveneOrchestration,
  planTask,
  rateEvaluation,
  respondToApproval,
  runSingleNode,
  answerQuestion,
  cancelQuestion,
  saveStudioSession,
  sendActiveRunMessage,
  updateProject,
  type Agent,
  type CapabilityProfile,
  type CliToolStatus,
  type ExistingGridAgent,
  type ManagerAction,
  type ModelChoice,
  type OrchestratorPlan,
  type OrchestratorPreset,
  type OrchestratorSettings,
  type PendingQuestion,
  type PlannedStep,
  type PriorStepContext,
  type Project,
  type ProjectDecision,
  type RagSource,
  type SequencedOrchestrationEvent,
  type StepTargetType,
  type TaskDomain,
  type TaskEvaluation,
} from "../api";
import { WorkspacePicker } from "./WorkspacePicker";
import { isTauriRuntime, pickSaveMarkdownPath } from "../workspace";
import { NotificationCenter } from "./NotificationCenter";
import { QuickTaskModal } from "./QuickTaskModal";
import { MemoryPanel } from "./MemoryPanel";
import { WorkspaceChip } from "./shell/WorkspaceChip";
import { OrchestrationConfigPopover } from "./studio/OrchestrationConfigPopover";
import {
  MenuIcon,
  PROJECT_ICONS,
  ProjectIcon,
  ProjectIconGlyph,
  PromptDialog,
  RefreshIcon,
  SearchIcon,
  SettingsIcon,
  TrashIcon,
  resolveProjectIcon,
  useToast,
  type ProjectIconId,
} from "./ui";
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
  | "security"
  | "hooks"
  | "ops";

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
  onRefreshAgents?: () => Promise<void> | void;
  embeddedInShell?: boolean;
  externalPromptRequest?: { id: number; prompt: string } | null;
  externalCliModelKey?: { id: number; key: string } | null;
  topRightSlot?: React.ReactNode;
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
  targetType?: StepTargetType | null;
  targetId?: string | null;
  providerId?: string | null;
  externalSessionId?: string | null;
  turnCount?: number;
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
  workspaceDir?: string | null;
  title: string;
  subtitle: string;
  status: NodeStatus;
  updatedAt: string;
  lastActivityTs?: number;
  presetId: string;
  orchestratorModelKey: string;
  plan: OrchestratorPlan | null;
  selectedNodeId: string;
  openTabs: string[];
  activeTab: string; // nodeId
  detailSubTab: "messages" | "details" | "steps" | "cli" | "json";
  chatMessages: TaskChatMsg[];
  nodes: GridNode[];
  edges: GridEdge[];
};

const STORAGE_KEY = "agentgrid_studio_tasks_v1";
const SIDEBAR_WIDTH_STORAGE_KEY = "agentgrid_studio_sidebar_width_v1";
const DEFAULT_SIDEBAR_WIDTH = 276;
const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 540;
const NODE_W = 244;
const NODE_H = 146;

const PROJECT_COLORS = ["#3b82f6", "#10b981", "#f59e0b", "#ec4899", "#8b5cf6", "#06b6d4", "#ef4444"];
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
    lastActivityTs: Date.now(),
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
          nodes: t.nodes.map((n) =>
            n.status === "running" || n.status === "waiting" ? { ...n, status: "idle" } : n,
          ),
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
  onRefreshAgents,
  embeddedInShell = false,
  externalPromptRequest = null,
  externalCliModelKey = null,
  topRightSlot,
}: Props) {
  const { pushToast: pushGlobalToast } = useToast();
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
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const [activeTaskId, setActiveTaskId] = useState<string>(() => tasks[0]?.id ?? "");
  const [searchQuery, setSearchQuery] = useState("");
  const [taskStatusFilter, setTaskStatusFilter] = useState<"all" | "active" | "done">("all");
  const [renameProjectTarget, setRenameProjectTarget] = useState<Project | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarHovered, setSidebarHovered] = useState(false);
  const sidebarHoverTimerRef = useRef<number | null>(null);

  const openHoverSidebar = useCallback(() => {
    if (sidebarHoverTimerRef.current !== null) {
      window.clearTimeout(sidebarHoverTimerRef.current);
      sidebarHoverTimerRef.current = null;
    }
    setSidebarHovered(true);
  }, []);

  const scheduleCloseHoverSidebar = useCallback(() => {
    if (sidebarHoverTimerRef.current !== null) {
      window.clearTimeout(sidebarHoverTimerRef.current);
    }
    sidebarHoverTimerRef.current = window.setTimeout(() => {
      sidebarHoverTimerRef.current = null;
      setSidebarHovered(false);
    }, 180);
  }, []);

  useEffect(() => {
    return () => {
      if (sidebarHoverTimerRef.current !== null) {
        window.clearTimeout(sidebarHoverTimerRef.current);
      }
    };
  }, []);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteSearch, setPaletteSearch] = useState("");

  // Resizable left sidebar, bottom drawer & right chat panel state
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY));
      if (Number.isFinite(saved) && saved >= MIN_SIDEBAR_WIDTH && saved <= MAX_SIDEBAR_WIDTH) {
        return Math.round(saved);
      }
    } catch {
      // yoksay
    }
    return DEFAULT_SIDEBAR_WIDTH;
  });
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);

  const [drawerHeight, setDrawerHeight] = useState(290);
  const [drawerCollapsed, setDrawerCollapsed] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const lastExpandedHeightRef = useRef(290);
  const workspaceRef = useRef<HTMLDivElement | null>(null);

  const [chatPanelWidth, setChatPanelWidth] = useState(420);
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
  const [liveStatusHint, setLiveStatusHint] = useState<string | null>(null);
  const managerPlanStartedAtRef = useRef<number | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const stepNodeMapRef = useRef<Map<number, string>>(new Map());
  const runSeqRef = useRef(0);
  const sessionsHydratedRef = useRef(false);
  const savedSnapshotsRef = useRef<Map<string, string>>(new Map());
  const runCursorRef = useRef<Record<string, { runId: string; lastSeq: number }>>((() => {
    try {
      const raw = localStorage.getItem("mar.studio.runCursors.v1");
      return raw ? (JSON.parse(raw) as Record<string, { runId: string; lastSeq: number }>) : {};
    } catch {
      return {};
    }
  })());
  const reattachSessionRunRef = useRef<(taskId: string) => Promise<void>>(async () => undefined);
  // İzole canlı CLI ring-buffer: tasks / localStorage / SQLite'a hiç yazılmaz (sıfır disk/grid yükü)
  const cliLogsByNodeRef = useRef<Map<string, { parsed: string; raw: string }>>(new Map());
  const [cliLogTick, setCliLogTick] = useState(0);
  const [cliRawMode, setCliRawMode] = useState(false);

  const appendCliLog = useCallback((nodeId: string, kind: "parsed" | "raw", chunk: string) => {
    if (!nodeId || !chunk) return;
    const prev = cliLogsByNodeRef.current.get(nodeId) ?? { parsed: "", raw: "" };
    const next =
      kind === "raw"
        ? { ...prev, raw: (prev.raw + chunk).slice(-64_000) }
        : { ...prev, parsed: (prev.parsed + chunk).slice(-64_000) };
    cliLogsByNodeRef.current.set(nodeId, next);
    setCliLogTick((v) => v + 1);
  }, []);
  const [pendingAutoStart, setPendingAutoStart] = useState<{ taskId: string; prompt: string } | null>(null);
  const [planning, setPlanning] = useState(false);
  const [pendingPlanChoice, setPendingPlanChoice] = useState<{
    taskId: string;
    prompt: string;
    question: string;
    options: Array<{
      id: "single-fast" | "parallel-team" | "plan-build-review";
      label: string;
      description: string;
      directive: string;
    }>;
    selectedOptionId: "single-fast" | "parallel-team" | "plan-build-review";
  } | null>(null);
  const [pendingTaskQuestions, setPendingTaskQuestions] = useState<
    Array<PendingQuestion & { taskId: string; stepIndex: number }>
  >([]);
  const [questionFreeTexts, setQuestionFreeTexts] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [sessionMenu, setSessionMenu] = useState<{ x: number; y: number; taskId: string } | null>(null);
  const [nodeMenu, setNodeMenu] = useState<{ x: number; y: number; nodeId: string } | null>(null);
  const [projectMenu, setProjectMenu] = useState<{ x: number; y: number; projectId: string } | null>(null);

  // Dedicated Görev Sohbeti panel, node linking, single-node run & projects
  const [showChatPanel, setShowChatPanel] = useState(true);
  const [quickTaskOpen, setQuickTaskOpen] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  useEffect(() => {
    if (embeddedInShell) return;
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
          "6": "hooks",
          "7": "ops",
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
  }, [embeddedInShell, onChangeSecondaryView, quickTaskOpen]);

  useEffect(() => {
    if (!externalPromptRequest) return;
    setChatInput(externalPromptRequest.prompt);
    setShowChatPanel(true);
    window.setTimeout(() => chatInputRef.current?.focus(), 40);
  }, [externalPromptRequest]);

  useEffect(() => {
    if (!externalCliModelKey || !activeTaskId) return;
    setTasks((prev) =>
      prev.map((t) =>
        t.id === activeTaskId ? { ...t, orchestratorModelKey: externalCliModelKey.key } : t,
      ),
    );
    setShowChatPanel(true);
    pushGlobalToast({
      title: "CLI aracı seçildi",
      body: "Aktif görev yönetici modeli güncellendi.",
      tone: "success",
    });
  }, [externalCliModelKey, activeTaskId, pushGlobalToast]);

  async function handleExportActiveTask() {
    if (!activeTask) return;
    const slug =
      activeTask.title
        .toLowerCase()
        .replace(/[^a-z0-9\p{L}]+/giu, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48) || "gorev";
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const suggestedName = `gorev-${slug}-${stamp}.md`;
    const payload = {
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
    };

    try {
      if (isTauriRuntime()) {
        const targetPath = await pickSaveMarkdownPath(suggestedName, workspaceDir);
        if (!targetPath) return;
        const res = await exportStudioTaskMarkdown({ ...payload, targetPath });
        setExportNotice(`Kaydedildi: ${res.path}`);
        window.setTimeout(() => setExportNotice(null), 5000);
        return;
      }

      const savePicker = (
        window as Window & {
          showSaveFilePicker?: (options?: {
            suggestedName?: string;
            types?: Array<{ description?: string; accept: Record<string, string[]> }>;
          }) => Promise<{
            name: string;
            createWritable: () => Promise<{
              write: (data: string) => Promise<void>;
              close: () => Promise<void>;
            }>;
          }>;
        }
      ).showSaveFilePicker;

      if (typeof savePicker === "function") {
        let handle: {
          name: string;
          createWritable: () => Promise<{
            write: (data: string) => Promise<void>;
            close: () => Promise<void>;
          }>;
        };
        try {
          handle = await savePicker({
            suggestedName,
            types: [{ description: "Markdown", accept: { "text/markdown": [".md"] } }],
          });
        } catch (pickerErr) {
          if (pickerErr instanceof DOMException && pickerErr.name === "AbortError") {
            return;
          }
          throw pickerErr;
        }
        const res = await exportStudioTaskMarkdown({ ...payload, skipWrite: true });
        const writable = await handle.createWritable();
        await writable.write(res.markdown);
        await writable.close();
        setExportNotice(`Kaydedildi: ${handle.name}`);
        window.setTimeout(() => setExportNotice(null), 5000);
        return;
      }

      const res = await exportStudioTaskMarkdown(payload);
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
  const [pendingManagerApprovals, setPendingManagerApprovals] = useState<
    Array<{
      approvalId: string;
      taskId: string;
      action: ManagerAction;
      summary: string;
      busy?: boolean;
    }>
  >([]);

  async function handleResolveManagerApproval(approvalId: string, approved: boolean) {
    setPendingManagerApprovals((prev) =>
      prev.map((item) => (item.approvalId === approvalId ? { ...item, busy: true } : item)),
    );
    try {
      await respondToApproval(approvalId, approved);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Onay işlemi gönderilemedi.");
      setPendingManagerApprovals((prev) =>
        prev.map((item) => (item.approvalId === approvalId ? { ...item, busy: false } : item)),
      );
    }
  }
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

  const pushToast = useCallback(
    (type: ToastItem["type"], text: string) => {
      if (embeddedInShell) {
        pushGlobalToast({
          title: text,
          tone: type === "error" ? "danger" : type === "success" ? "success" : "info",
        });
        return;
      }
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setToasts((prev) => [...prev.slice(-3), { id, type, text }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 3600);
    },
    [embeddedInShell, pushGlobalToast],
  );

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
  const [creatingProjectBusy, setCreatingProjectBusy] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectColor, setNewProjectColor] = useState(PROJECT_COLORS[0]);
  const [newProjectIcon, setNewProjectIcon] = useState<ProjectIconId | "">("");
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

  // Hydrate studio sessions from SQLite (migrating localStorage tasks on first load)
  useEffect(() => {
    let cancelled = false;
    void fetchStudioSessions<Partial<StudioTask>>()
      .then((res) => {
        if (cancelled) return;
        let hydratedActiveId = activeTaskId;
        const remote = Array.isArray(res.sessions) ? res.sessions : [];
        if (remote.length > 0) {
          const inferWorkspaceDir = (s: Partial<StudioTask>): string | null => {
            if (typeof s.workspaceDir === "string" && s.workspaceDir.trim()) {
              return s.workspaceDir.trim();
            }
            const rawNodes = Array.isArray(s.nodes) ? (s.nodes as GridNode[]) : [];
            const trig = rawNodes.find((n) => n.role === "Tetikleyici" || n.id.endsWith("_trig"));
            const joDir =
              trig?.jsonOutput && typeof trig.jsonOutput.workspaceDir === "string"
                ? trig.jsonOutput.workspaceDir.trim()
                : "";
            if (joDir) return joDir;
            const stepDetail = trig?.steps?.[0]?.detail?.trim() ?? "";
            if (/^([a-zA-Z]:[\\/]|\/)/.test(stepDetail)) {
              return stepDetail;
            }
            return null;
          };

          const normalized: StudioTask[] = remote
            .filter((s): s is Partial<StudioTask> & { id: string } => typeof s?.id === "string" && Boolean(s.id))
            .map((s, idx) => {
              const nodes = Array.isArray(s.nodes) ? (s.nodes as GridNode[]) : [];
              const firstId = nodes[0]?.id ?? "";
              return {
                id: s.id,
                projectId: s.projectId ?? null,
                workspaceDir: inferWorkspaceDir(s),
                title: s.title || "Görev Oturumu",
                subtitle: s.subtitle || "",
                status: s.status === "running" ? "idle" : ((s.status as NodeStatus) || "idle"),
                updatedAt: s.updatedAt || nowShort(),
                lastActivityTs: typeof s.lastActivityTs === "number" ? s.lastActivityTs : Date.now() - idx * 1000,
                presetId: s.presetId || "builtin-preset-auto",
                orchestratorModelKey: s.orchestratorModelKey || "auto",
                plan: (s.plan as OrchestratorPlan | null) ?? null,
                selectedNodeId: s.selectedNodeId || firstId,
                openTabs: Array.isArray(s.openTabs) && s.openTabs.length > 0 ? s.openTabs : firstId ? [firstId] : [],
                activeTab: s.selectedNodeId || firstId,
                detailSubTab: "messages",
                chatMessages: Array.isArray(s.chatMessages) ? (s.chatMessages as TaskChatMsg[]) : [],
                nodes: nodes.map((n) => ({
                  ...n,
                  status: n.status === "running" || n.status === "waiting" ? "idle" : n.status,
                })),
                edges: Array.isArray(s.edges) ? (s.edges as GridEdge[]) : [],
              };
            });
          if (normalized.length > 0) {
            for (const item of normalized) {
              savedSnapshotsRef.current.set(item.id, JSON.stringify(item));
            }
            tasksRef.current = normalized;
            setTasks(normalized);
            hydratedActiveId = normalized.some((t) => t.id === activeTaskId)
              ? activeTaskId
              : normalized[0].id;
            setActiveTaskId(hydratedActiveId);
            const activeHydrated = normalized.find((t) => t.id === hydratedActiveId);
            onWorkspaceChange(activeHydrated?.workspaceDir ?? "");
          }
        }
        sessionsHydratedRef.current = true;
        if (hydratedActiveId) {
          void reattachSessionRunRef.current(hydratedActiveId);
        }
      })
      .catch(() => {
        sessionsHydratedRef.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist tasks to localStorage + debounced sync to SQLite
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
    } catch {
      // yoksay
    }
    if (!sessionsHydratedRef.current) return;
    const timer = window.setTimeout(() => {
      for (const task of tasks) {
        const serialized = JSON.stringify(task);
        if (savedSnapshotsRef.current.get(task.id) === serialized) continue;
        savedSnapshotsRef.current.set(task.id, serialized);
        void saveStudioSession(task.id, task as unknown as Record<string, unknown>).catch(
          () => undefined,
        );
      }
    }, 650);
    return () => window.clearTimeout(timer);
  }, [tasks]);

  // Persist left sidebar width to localStorage
  useEffect(() => {
    if (isResizingSidebar) return;
    try {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth));
    } catch {
      // yoksay
    }
  }, [sidebarWidth, isResizingSidebar]);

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
    el.style.height = `${Math.min(180, Math.max(54, el.scrollHeight))}px`;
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
        if (paletteOpen) {
          setPaletteOpen(false);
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
  }, [dialog, shortcutsOpen, decisionsModal, linkingFromNodeId, sessionMenu, nodeMenu, paletteOpen]);

  const updateTask = useCallback((taskId: string, updater: (t: StudioTask) => StudioTask) => {
    setTasks((prev) =>
      prev.map((t) => {
        if (t.id !== taskId) return t;
        const next = updater(t);
        const meaningfulChange =
          next.status !== t.status ||
          next.chatMessages !== t.chatMessages ||
          next.nodes !== t.nodes ||
          next.edges !== t.edges ||
          next.plan !== t.plan ||
          next.title !== t.title ||
          next.subtitle !== t.subtitle ||
          next.workspaceDir !== t.workspaceDir ||
          next.projectId !== t.projectId;
        return meaningfulChange ? { ...next, lastActivityTs: Date.now() } : next;
      }),
    );
  }, []);

  function handleCreateTask() {
    const next: StudioTask = {
      ...createBlankTask(tasks.length + 1, readySummary),
      workspaceDir: null,
    };
    setTasks((prev) => [next, ...prev]);
    setActiveTaskId(next.id);
    onWorkspaceChange("");
    onChangeSecondaryView(null);
    setSessionMenu(null);
  }

  function handleCreateTaskInProject(projectId: string) {
    const projectWs = projects.find((p) => p.id === projectId)?.workspaceDir?.trim() || null;
    const next: StudioTask = {
      ...createBlankTask(tasks.length + 1, readySummary),
      projectId,
      workspaceDir: projectWs,
    };
    setTasks((prev) => [next, ...prev]);
    setCollapsedProjects((prev) => ({ ...prev, [projectId]: false }));
    setActiveTaskId(next.id);
    onWorkspaceChange(projectWs ?? "");
    onChangeSecondaryView(null);
    setProjectMenu(null);
    setShowChatPanel(true);
    window.setTimeout(() => chatInputRef.current?.focus(), 40);
  }

  function handleRenameProject(projectId: string) {
    const proj = projects.find((p) => p.id === projectId);
    setProjectMenu(null);
    if (!proj) return;
    setRenameProjectTarget(proj);
  }

  async function confirmRenameProject(nextName: string) {
    if (!renameProjectTarget) return;
    const targetId = renameProjectTarget.id;
    setRenameProjectTarget(null);
    if (!nextName || nextName === renameProjectTarget.name) return;
    try {
      const { project } = await updateProject(targetId, { name: nextName });
      setProjects((prev) => prev.map((p) => (p.id === targetId ? project : p)));
      pushToast("success", "Proje adı güncellendi.");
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

  async function handleChangeProjectIcon(projectId: string, icon: ProjectIconId) {
    setProjectMenu(null);
    try {
      const { project } = await updateProject(projectId, { icon });
      setProjects((prev) => prev.map((p) => (p.id === projectId ? project : p)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Proje ikonu güncellenemedi.");
    }
  }

  function openSession(taskId: string) {
    setActiveTaskId(taskId);
    onChangeSecondaryView(null);
    setSessionMenu(null);
    const target = tasksRef.current.find((t) => t.id === taskId);
    onWorkspaceChange(target?.workspaceDir ?? "");
    if (!abortRef.current) {
      void reattachSessionRunRef.current(taskId);
    }
  }

  function handleWorkspaceDirChange(dir: string) {
    onWorkspaceChange(dir);
    const cleaned = dir.trim() || null;
    const targetTaskId = activeTaskId;
    updateTask(targetTaskId, (t) => ({ ...t, workspaceDir: cleaned }));
    if (cleaned) {
      void ensureProjectForWorkspace(cleaned)
        .then(({ project, created }) => {
          setProjects((prev) =>
            prev.some((p) => p.id === project.id) ? prev : [project, ...prev],
          );
          updateTask(targetTaskId, (t) => ({
            ...t,
            workspaceDir: project.workspaceDir ?? cleaned,
            projectId: project.id,
          }));
          if (created) {
            pushToast("success", `Proje oluşturuldu ve sohbet bağlandı: ${project.name}`);
          }
        })
        .catch(() => undefined);
    }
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
    savedSnapshotsRef.current.delete(taskId);
    void deleteStudioSessionApi(taskId).catch(() => undefined);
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
        targetType: step.targetType,
        targetId: step.targetId,
        providerId: step.providerId,
        externalSessionId: step.externalSessionId ?? null,
        turnCount: 1,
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
          providerId: step.providerId,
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
      const defaultOptionId: "single-fast" | "parallel-team" | "plan-build-review" =
        res.plan.steps.length >= 3 ? "plan-build-review" : res.plan.steps.length === 2 ? "parallel-team" : "single-fast";
      const options = [
        {
          id: "single-fast" as const,
          label: "1. Hızlı Tek Ajan",
          description: "Tek bir uzman ajanla en kısa sürede doğrudan sonuca git.",
          directive: "Yönetici olarak bu işi yalnızca tek bir uzman ajanla hızlı ve doğrudan tamamla:",
        },
        {
          id: "parallel-team" as const,
          label: "2. Paralel Uzman Takımı",
          description: "Görevi 2 paralel uzman alt ajana böl, sonuçları tek yanıtta birleştir.",
          directive: "Yönetici olarak bu işi 2 paralel uzman alt ajana bölerek yürüt ve sonuçları birleştir:",
        },
        {
          id: "plan-build-review" as const,
          label: "3. Planla → Uygula → Denetle",
          description: "Önce mimari plan, ardından uygulama, sonunda test ve kalite kontrolü yap.",
          directive: "Yönetici olarak bu işi sırayla Planlayıcı, Kodcu ve Denetçi/Testçi adımlarıyla yürüt:",
        },
      ];
      const question = `Görev alındı ("${promptText.trim().slice(0, 60)}"). Bunu nasıl yapalım? Aşağıdan bir yaklaşım seçip onaylayın:`;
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
        chatMessages: [
          ...t.chatMessages,
          {
            sender: "Yönetici Ajan",
            role: "agent",
            text: question,
            time: nowShort(),
          },
        ],
      }));
      setPendingPlanChoice({
        taskId,
        prompt: promptText.trim(),
        question,
        options,
        selectedOptionId: defaultOptionId,
      });
      setDrawerCollapsed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Plan oluşturulamadı.");
    } finally {
      setPlanning(false);
    }
  }

  function collectPriorSteps(task: StudioTask): PriorStepContext[] {
    return task.nodes
      .filter((n) => !isChatTrigger(n) && !isManagerNode(n) && (n.status === "done" || n.status === "stopped" || n.status === "error" || n.status === "running"))
      .map((n) => {
        const lastOut = [...n.messages].reverse().find((m) => m.type === "output")?.text ?? "";
        return {
          name: n.name,
          status: n.status === "done" ? "done" : n.status === "error" ? "error" : "stopped",
          output: lastOut.trim() || "(Çıktı henüz yok)",
        };
      });
  }

  function extractConversationHistory(node: GridNode): Array<{ role: "user" | "assistant"; content: string }> {
    const history: Array<{ role: "user" | "assistant"; content: string }> = [];
    for (const m of node.messages) {
      const clean = m.text.trim();
      if (!clean || clean === "(Çıktı yok)") continue;
      if (m.type === "input" || m.type === "handoff") {
        history.push({ role: "user", content: clean.slice(0, 4000) });
      } else if (m.type === "output") {
        history.push({ role: "assistant", content: clean.slice(0, 4000) });
      }
    }
    return history.slice(-16);
  }

  function collectExistingGridAgents(task: StudioTask): ExistingGridAgent[] {
    return task.nodes
      .filter((n) => !isChatTrigger(n) && !isManagerNode(n))
      .map((n) => {
        const jo = (n.jsonOutput ?? {}) as Record<string, unknown>;
        const targetTypeRaw = n.targetType ?? (typeof jo.targetType === "string" ? jo.targetType : null);
        const targetType: StepTargetType | null =
          targetTypeRaw === "cli" || targetTypeRaw === "agent" || targetTypeRaw === "model"
            ? targetTypeRaw
            : null;
        const targetId = n.targetId ?? (typeof jo.targetId === "string" ? jo.targetId : null);
        const providerId = n.providerId ?? (typeof jo.providerId === "string" ? jo.providerId : null);
        const rawModel = typeof jo.model === "string" ? jo.model : null;
        const externalSessionId =
          n.externalSessionId ??
          (typeof jo.externalSessionId === "string" ? jo.externalSessionId : null);
        const lastOut = [...n.messages].reverse().find((m) => m.type === "output")?.text ?? "";
        return {
          id: n.id,
          name: n.name,
          role: n.role,
          targetType,
          targetId,
          providerId,
          model: rawModel,
          targetLabel: n.model,
          status: n.status,
          externalSessionId,
          lastOutput: lastOut.trim(),
          conversationHistory: extractConversationHistory(n),
        };
      });
  }

  function resolveStepNodeId(taskId: string, stepIndex: number): string {
    return stepNodeMapRef.current.get(stepIndex) ?? `${taskId}_step_${stepIndex}`;
  }

  function mergePlanIntoGraph(
    task: StudioTask,
    nextPlan: OrchestratorPlan,
    runSeq: string,
  ): {
    nextNodes: GridNode[];
    nextEdges: GridEdge[];
    stepNodeMap: Map<number, string>;
    focusNodeId: string | null;
  } {
    const t = nowFull();
    const colors = ["#10b981", "#f59e0b", "#ec4899", "#06b6d4", "#a855f7"];
    const nextNodes: GridNode[] = task.nodes.map((n) => ({
      ...n,
      messages: [...n.messages],
      steps: [...n.steps],
    }));
    const nextEdges: GridEdge[] = [...task.edges];
    const edgeSet = new Set(nextEdges.map((e) => `${e.from}->${e.to}`));
    const addEdge = (from: string, to: string) => {
      if (!from || !to || from === to) return;
      const key = `${from}->${to}`;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        nextEdges.push({ from, to });
      }
    };

    const trigNode = nextNodes.find((n) => isChatTrigger(n));
    const managerNode = nextNodes.find((n) => isManagerNode(n));
    if (trigNode) {
      trigNode.status = "done";
      const lastTrig = trigNode.messages[trigNode.messages.length - 1];
      if (!lastTrig || lastTrig.text !== nextPlan.task) {
        trigNode.messages.push({
          from: "Kullanıcı",
          to: trigNode.name,
          time: t,
          type: "input",
          text: nextPlan.task,
        });
      }
    }
    if (managerNode) {
      const planDurSec = managerPlanStartedAtRef.current
        ? `${Math.max(0.1, (Date.now() - managerPlanStartedAtRef.current) / 1000).toFixed(1)}s`
        : "0.1s";
      managerNode.status = "done";
      managerNode.duration = planDurSec;
      managerNode.steps = managerNode.steps.map((st) =>
        st.tool === "manager.plan" && st.status === "running"
          ? {
              ...st,
              name: "Plan Hazırlandı",
              duration: planDurSec,
              status: "done",
              detail: nextPlan.reasoning.slice(0, 140),
            }
          : st,
      );
      managerNode.messages.push(
        { from: "Sohbet Girişi", to: managerNode.name, time: t, type: "input", text: nextPlan.task },
        { from: managerNode.name, to: "İç Düşünce", time: t, type: "thought", text: nextPlan.reasoning },
      );
      if (nextPlan.steps.length > 0) {
        managerNode.messages.push({
          from: managerNode.name,
          to: nextPlan.steps.map((s) => s.name).join(" → "),
          time: t,
          type: "handoff",
          text: nextPlan.steps
            .map(
              (s, idx) =>
                `[${idx + 1}] ${s.action === "continue" ? "↻ Devam: " : "+ Yeni: "}${s.name} ⇒ ${s.targetLabel}`,
            )
            .join("\n"),
        });
      }
    }

    const stepNodeMap = new Map<number, string>();
    const stepIdToNodeId = new Map<string, string>();
    const existingById = new Map(nextNodes.map((n) => [n.id, n]));
    let focusNodeId: string | null = null;

    // 1. Her adım için hedef düğümü belirle (mevcut ajanı devam ettir veya yeni düğüm ekle)
    nextPlan.steps.forEach((step, idx) => {
      if (step.action === "continue" && step.existingNodeId && existingById.has(step.existingNodeId)) {
        const target = existingById.get(step.existingNodeId)!;
        const nextTurn = (target.turnCount ?? 1) + 1;
        target.stepIndex = idx;
        target.turnCount = nextTurn;
        target.status = "idle";
        target.messages.push({
          from: "Yönetici Ajan",
          to: `${target.name} (Tur #${nextTurn})`,
          time: t,
          type: "input",
          text: `${step.instruction}\n\nDevam gerekçesi: ${step.reason}`,
        });
        target.steps.push({
          name: `Devam Turu #${nextTurn}`,
          tool: `${step.targetType}.${step.targetId}`,
          duration: "—",
          status: "idle",
          detail: step.targetLabel,
        });
        stepNodeMap.set(idx, target.id);
        stepIdToNodeId.set(step.id, target.id);
        if (!focusNodeId) focusNodeId = target.id;
        return;
      }

      const newNodeId = `${task.id}_r${runSeq}_s${idx}`;
      const baseRole =
        step.targetType === "cli" ? "Oturumlu CLI" : step.targetType === "agent" ? "Ajan" : "Model";

      // Bağlanacak referans düğümün konumuna göre çakışmayan koordinat hesapla
      const anchorIds = [
        ...(step.connectFromNodeIds ?? []),
        ...(step.dependsOn ?? []).map((dep) => stepIdToNodeId.get(dep) ?? dep),
        ...(step.parentStepId ? [stepIdToNodeId.get(step.parentStepId) ?? step.parentStepId] : []),
      ].filter((id) => existingById.has(id));

      const anchors = anchorIds.map((id) => existingById.get(id)!);
      const maxExistingX = nextNodes.reduce((acc, n) => Math.max(acc, n.x), 330);
      const candidateX =
        anchors.length > 0
          ? Math.max(...anchors.map((a) => a.x)) + 290
          : maxExistingX + 290;
      let candidateY =
        anchors.length > 0
          ? Math.round(anchors.reduce((sum, a) => sum + a.y, 0) / anchors.length)
          : 110;
      while (
        nextNodes.some((n) => Math.abs(n.x - candidateX) < 210 && Math.abs(n.y - candidateY) < 115)
      ) {
        candidateY += 155;
      }

      const spawned: GridNode = {
        id: newNodeId,
        stepIndex: idx,
        name: step.name,
        role: step.isSubAgent ? `Alt Ajan · ${baseRole}` : baseRole,
        model: step.targetLabel,
        targetType: step.targetType,
        targetId: step.targetId,
        providerId: step.providerId,
        externalSessionId: step.externalSessionId ?? null,
        turnCount: 1,
        color: colors[(nextNodes.length + idx) % colors.length],
        x: candidateX,
        y: candidateY,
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
          providerId: step.providerId,
          model: step.model,
          score: step.score,
          isSubAgent: Boolean(step.isSubAgent),
          dependsOn: step.dependsOn ?? [],
        },
      };

      nextNodes.push(spawned);
      existingById.set(spawned.id, spawned);
      stepNodeMap.set(idx, spawned.id);
      stepIdToNodeId.set(step.id, spawned.id);
      if (!focusNodeId) focusNodeId = spawned.id;
    });

    // 2. Yeni kenarları mevcut grafa ekle
    nextPlan.steps.forEach((step, idx) => {
      const targetNodeId = stepNodeMap.get(idx);
      if (!targetNodeId) return;
      const upstreamNodeIds = new Set<string>();
      for (const cid of step.connectFromNodeIds ?? []) {
        if (existingById.has(cid)) upstreamNodeIds.add(cid);
      }
      if (step.parentStepId && stepIdToNodeId.has(step.parentStepId)) {
        upstreamNodeIds.add(stepIdToNodeId.get(step.parentStepId)!);
      }
      for (const depId of step.dependsOn ?? []) {
        if (stepIdToNodeId.has(depId)) {
          upstreamNodeIds.add(stepIdToNodeId.get(depId)!);
        }
      }
      if (upstreamNodeIds.size === 0 && step.action !== "continue" && managerNode) {
        addEdge(managerNode.id, targetNodeId);
      } else {
        for (const fromId of upstreamNodeIds) {
          addEdge(fromId, targetNodeId);
        }
      }
    });

    return { nextNodes, nextEdges, stepNodeMap, focusNodeId };
  }

  function persistRunCursor(taskId: string, runId: string, lastSeq: number) {
    runCursorRef.current[taskId] = { runId, lastSeq };
    try {
      localStorage.setItem("mar.studio.runCursors.v1", JSON.stringify(runCursorRef.current));
    } catch {
      // yoksay
    }
  }

  function setManagerNodePlanning(taskId: string, detailMessage: string, promptText?: string) {
    if (!managerPlanStartedAtRef.current) {
      managerPlanStartedAtRef.current = Date.now();
    }
    setLiveStatusHint(detailMessage);
    const tFull = nowFull();
    updateTask(taskId, (t) => ({
      ...t,
      status: "running",
      nodes: t.nodes.map((n) => {
        if (isChatTrigger(n) && promptText) {
          const lastMsg = n.messages[n.messages.length - 1];
          const nextMsgs =
            lastMsg?.text === promptText
              ? n.messages
              : [
                  ...n.messages,
                  { from: "Kullanıcı", to: n.name, time: tFull, type: "input" as const, text: promptText },
                ];
          return { ...n, status: "done", duration: "0.1s", messages: nextMsgs };
        }
        if (isManagerNode(n)) {
          const hasRunningPlanStep = n.steps.some(
            (st) => st.tool === "manager.plan" && st.status === "running",
          );
          const nextSteps = hasRunningPlanStep
            ? n.steps.map((st) =>
                st.tool === "manager.plan" && st.status === "running"
                  ? { ...st, detail: detailMessage }
                  : st,
              )
            : [
                ...n.steps,
                {
                  name: "Görev Planlanıyor",
                  tool: "manager.plan",
                  duration: "…",
                  status: "running" as const,
                  detail: detailMessage,
                },
              ];
          const lastMsg = n.messages[n.messages.length - 1];
          const nextMsgs =
            lastMsg?.to === "Planlama"
              ? [...n.messages.slice(0, -1), { ...lastMsg, text: detailMessage }]
              : [
                  ...n.messages,
                  {
                    from: n.name,
                    to: "Planlama",
                    time: tFull,
                    type: "thought" as const,
                    text: detailMessage,
                  },
                ];
          return {
            ...n,
            status: "running",
            duration: "…",
            messages: nextMsgs,
            steps: nextSteps,
          };
        }
        return n;
      }),
    }));
  }

  function handleOrchestrationEvent(taskId: string, ev: SequencedOrchestrationEvent) {
    const evSeq = typeof ev._seq === "number" ? ev._seq : 0;
    const currentRunId =
      ev.type === "run_started"
        ? ev.runId
        : activeRunIdRef.current ?? runCursorRef.current[taskId]?.runId ?? null;
    if (evSeq > 0 && currentRunId) {
      const prevCursor = runCursorRef.current[taskId];
      if (prevCursor && prevCursor.runId === currentRunId && evSeq <= prevCursor.lastSeq) {
        return;
      }
      runCursorRef.current[taskId] = { runId: currentRunId, lastSeq: evSeq };
      if (ev.type !== "step_delta" || evSeq % 8 === 0) {
        persistRunCursor(taskId, currentRunId, evSeq);
      }
    }

    if (ev.type === "run_started") {
      activeRunIdRef.current = ev.runId;
      setActiveRunId(ev.runId);
      persistRunCursor(taskId, ev.runId, evSeq);
      pendingRagSourcesRef.current = [];
    } else if (ev.type === "manager_planning") {
      setManagerNodePlanning(taskId, ev.message);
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
      setLiveStatusHint(null);
      const snapshotTask = tasksRef.current.find((item) => item.id === taskId);
      // Yeniden bağlanma/replay sırasında aynı planId zaten tuvalde varsa düğümleri çoğaltma; eşlemeyi yenile
      if (snapshotTask?.plan?.planId === ev.plan.planId && snapshotTask.nodes.length > 2) {
        const rebuilt = new Map<number, string>();
        for (const n of snapshotTask.nodes) {
          if (typeof n.stepIndex === "number" && n.stepIndex >= 0) {
            rebuilt.set(n.stepIndex, n.id);
          }
        }
        stepNodeMapRef.current = rebuilt;
        return;
      }
      runSeqRef.current += 1;
      const runSeq = String(runSeqRef.current);
      const hasExistingWorkersSync = Boolean(
        snapshotTask?.nodes.some((n) => !isChatTrigger(n) && !isManagerNode(n)),
      );
      const shouldPreserveSync = Boolean(ev.plan.preserveGrid || hasExistingWorkersSync);
      const precomputedMap = new Map<number, string>();
      if (shouldPreserveSync) {
        const existingIds = new Set((snapshotTask?.nodes ?? []).map((n) => n.id));
        ev.plan.steps.forEach((step, idx) => {
          if (step.action === "continue" && step.existingNodeId && existingIds.has(step.existingNodeId)) {
            precomputedMap.set(idx, step.existingNodeId);
          } else {
            precomputedMap.set(idx, `${taskId}_r${runSeq}_s${idx}`);
          }
        });
      } else {
        ev.plan.steps.forEach((_, idx) => precomputedMap.set(idx, `${taskId}_step_${idx}`));
      }
      stepNodeMapRef.current = precomputedMap;

      updateTask(taskId, (t) => {
        const hasExistingWorkers = t.nodes.some((n) => !isChatTrigger(n) && !isManagerNode(n));
        const shouldPreserve = Boolean(ev.plan.preserveGrid || hasExistingWorkers);
        const lastMsg = t.chatMessages[t.chatMessages.length - 1];
        const alreadyLogged =
          lastMsg?.role === "agent" && lastMsg.text.includes(ev.plan.reasoning);
        const nextChatMessages = alreadyLogged
          ? t.chatMessages
          : [
              ...t.chatMessages,
              {
                sender: "Yönetici Ajan",
                role: "agent" as const,
                time: nowShort(),
                text: ev.plan.reasoning,
              },
            ];

        if (shouldPreserve) {
          const merged = mergePlanIntoGraph(t, ev.plan, runSeq);
          const nextSelected = merged.focusNodeId ?? t.selectedNodeId;
          const nextTabs =
            merged.focusNodeId && !t.openTabs.includes(merged.focusNodeId)
              ? [...t.openTabs, merged.focusNodeId]
              : t.openTabs;
          return {
            ...t,
            plan: ev.plan,
            nodes: merged.nextNodes,
            edges: merged.nextEdges,
            selectedNodeId: nextSelected,
            openTabs: nextTabs,
            activeTab: nextSelected,
            chatMessages: nextChatMessages,
          };
        }

        const { nextNodes, nextEdges } = buildGraphFromPlan(taskId, ev.plan);
        const planDurSec = managerPlanStartedAtRef.current
          ? `${Math.max(0.1, (Date.now() - managerPlanStartedAtRef.current) / 1000).toFixed(1)}s`
          : "0.1s";
        managerPlanStartedAtRef.current = null;
        return {
          ...t,
          plan: ev.plan,
          nodes: nextNodes.map((n) => (isManagerNode(n) ? { ...n, duration: planDurSec } : n)),
          edges: nextEdges,
          chatMessages: nextChatMessages,
        };
      });
    } else if (ev.type === "manager_action_approval") {
      setPendingManagerApprovals((prev) => [
        ...prev.filter((item) => item.approvalId !== ev.approvalId),
        {
          approvalId: ev.approvalId,
          taskId,
          action: ev.action,
          summary: ev.summary,
        },
      ]);
      updateTask(taskId, (t) => ({
        ...t,
        chatMessages: [
          ...t.chatMessages,
          {
            sender: "Yönetici Ajan",
            role: "agent",
            time: nowShort(),
            text: `⏳ Onayınız bekleniyor: ${ev.summary}`,
          },
        ],
      }));
    } else if (ev.type === "manager_action_result") {
      setPendingManagerApprovals((prev) =>
        prev.filter((item) => item.approvalId !== ev.approvalId),
      );
      updateTask(taskId, (t) => ({
        ...t,
        chatMessages: [
          ...t.chatMessages,
          {
            sender: "Yönetici Ajan",
            role: "agent",
            time: nowShort(),
            text: ev.approved && ev.ok ? `✓ ${ev.output}` : `✗ ${ev.output}`,
          },
        ],
      }));
      if (ev.approved && ev.ok) {
        if (ev.action.type === "open_new_chat") {
          openManagedNewSession({
            title: ev.action.title || "Yeni sohbet",
            initialTask: ev.action.initialMessage || "",
            autoStart: Boolean(ev.action.autoStart && ev.action.initialMessage),
            contextSummary: ev.action.contextSummary,
          });
        } else if (ev.action.type === "update_agent_instructions") {
          void Promise.resolve(onRefreshAgents?.()).catch(() => undefined);
          pushToast("success", ev.output);
        }
      }
    } else if (ev.type === "open_new_session_requested") {
      openManagedNewSession({
        title: ev.title,
        initialTask: ev.initialTask,
        autoStart: ev.autoStart,
        contextSummary: ev.contextSummary,
      });
    } else if (ev.type === "manager_live_reply") {
      updateTask(taskId, (t) => ({
        ...t,
        chatMessages: [
          ...t.chatMessages,
          {
            sender: "Yönetici Ajan",
            role: "agent",
            time: nowShort(),
            text: ev.message,
          },
        ],
      }));
    } else if (ev.type === "step_question_required") {
      setPendingTaskQuestions((prev) =>
        prev.some((q) => q.questionId === ev.questionId)
          ? prev
          : [
              ...prev,
              {
                taskId,
                stepIndex: ev.stepIndex,
                questionId: ev.questionId,
                agentName: ev.agentName,
                question: ev.question,
                options: ev.options,
                allowFreeText: ev.allowFreeText,
                expiresAt: ev.expiresAt,
              },
            ],
      );
      updateTask(taskId, (t) => ({
        ...t,
        chatMessages: [
          ...t.chatMessages,
          {
            sender: ev.agentName || "Ajan",
            role: "agent",
            time: nowShort(),
            text: ev.question,
          },
        ],
      }));
    } else if (ev.type === "manager_supervision") {
      const nodeId = resolveStepNodeId(taskId, ev.stepIndex);
      const elapsedSec = Math.round(ev.elapsedMs / 1000);
      const silentSec = Math.round(ev.silentMs / 1000);
      const supervisor = ev.supervisorName?.trim() || "Yönetici Ajan";
      const label =
        ev.action === "wait"
          ? `${supervisor} Denetimi (${elapsedSec}s) — Bekleniyor`
          : ev.action === "cancel_and_reassign"
            ? `${supervisor} Devretme → ${ev.newTargetLabel ?? "Alternatif kanal"}`
            : ev.action === "revise_and_restart"
              ? `${supervisor} Yeniden Başlatma`
              : `${supervisor} İptal`;
      updateTask(taskId, (t) => ({
        ...t,
        nodes: t.nodes.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                steps: [
                  ...n.steps,
                  {
                    name: label,
                    tool: ev.parentStepIndex != null ? "parent.supervise" : "manager.supervise",
                    duration: `${elapsedSec}s`,
                    status: ev.action === "abort_step" ? "stopped" : "done",
                    detail: `${ev.reason} (sessiz: ${silentSec}s)`,
                  },
                ],
              }
            : n,
        ),
        chatMessages:
          ev.action === "wait"
            ? t.chatMessages
            : [
                ...t.chatMessages,
                {
                  sender: `${supervisor} (Denetim)`,
                  role: "agent",
                  time: nowShort(),
                  text: `${label}: ${ev.reason}`,
                },
              ],
      }));
    } else if (ev.type === "step_reassigned") {
      const nodeId = resolveStepNodeId(taskId, ev.stepIndex);
      const tNow = nowFull();
      updateTask(taskId, (t) => ({
        ...t,
        nodes: t.nodes.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                model: ev.step.targetLabel,
                targetType: ev.step.targetType,
                targetId: ev.step.targetId,
                providerId: ev.step.providerId,
                externalSessionId: ev.step.externalSessionId ?? null,
                systemPrompt: ev.step.instruction,
                turnCount: (n.turnCount ?? 1) + 1,
                status: "idle",
                messages: [
                  ...n.messages,
                  {
                    from: "Yönetici Ajan (Denetim)",
                    to: `${n.name} (Deneme #${ev.attempt})`,
                    time: tNow,
                    type: "handoff",
                    text: `${ev.reason}\n\nYeni kanal: ${ev.step.targetLabel}\nGüncel talimat:\n${ev.step.instruction}`,
                  },
                ],
                steps: [
                  ...n.steps,
                  {
                    name: `Yeniden Atama (#${ev.attempt})`,
                    tool: `${ev.step.targetType}.${ev.step.targetId}`,
                    duration: "—",
                    status: "idle",
                    detail: `${ev.step.targetLabel} — ${ev.reason}`,
                  },
                ],
                jsonOutput: {
                  ...n.jsonOutput,
                  targetType: ev.step.targetType,
                  targetId: ev.step.targetId,
                  providerId: ev.step.providerId,
                  model: ev.step.model,
                  reassignedAttempt: ev.attempt,
                },
              }
            : n,
        ),
      }));
    } else if (ev.type === "step_appended") {
      const newNodeId = `${taskId}_r${runSeqRef.current}_dyn_${ev.stepIndex}`;
      stepNodeMapRef.current.set(ev.stepIndex, newNodeId);
      const tNow = nowFull();
      const colors = ["#10b981", "#f59e0b", "#ec4899", "#06b6d4", "#a855f7"];
      updateTask(taskId, (t) => {
        const managerNode = t.nodes.find((n) => isManagerNode(n));
        const depNodeIds = ev.dependsOnIndices
          .map((dIdx) => resolveStepNodeId(taskId, dIdx))
          .filter((id) => t.nodes.some((n) => n.id === id));
        const anchors = depNodeIds
          .map((id) => t.nodes.find((n) => n.id === id))
          .filter((n): n is GridNode => Boolean(n));
        const maxX = t.nodes.reduce((acc, n) => Math.max(acc, n.x), 330);
        const candidateX =
          anchors.length > 0 ? Math.max(...anchors.map((a) => a.x)) + 290 : maxX + 290;
        let candidateY =
          anchors.length > 0
            ? Math.round(anchors.reduce((sum, a) => sum + a.y, 0) / anchors.length)
            : 110;
        while (
          t.nodes.some(
            (n) => Math.abs(n.x - candidateX) < 210 && Math.abs(n.y - candidateY) < 115,
          )
        ) {
          candidateY += 155;
        }
        const baseRole =
          ev.step.targetType === "cli"
            ? "Oturumlu CLI"
            : ev.step.targetType === "agent"
              ? "Ajan"
              : "Model";
        const appended: GridNode = {
          id: newNodeId,
          stepIndex: ev.stepIndex,
          name: ev.step.name,
          role: baseRole,
          model: ev.step.targetLabel,
          targetType: ev.step.targetType,
          targetId: ev.step.targetId,
          providerId: ev.step.providerId,
          externalSessionId: null,
          turnCount: 1,
          color: colors[(t.nodes.length + ev.stepIndex) % colors.length],
          x: candidateX,
          y: candidateY,
          status: "idle",
          duration: "—",
          systemPrompt: ev.step.instruction,
          messages: [
            {
              from: "Yönetici Ajan",
              to: ev.step.name,
              time: tNow,
              type: "input",
              text: `${ev.step.instruction}\n\nEklenme gerekçesi: ${ev.reason}`,
            },
          ],
          steps: [
            {
              name: "Canlı Görev Eklendi",
              tool: `${ev.step.targetType}.${ev.step.targetId}`,
              duration: "—",
              status: "idle",
              detail: ev.step.targetLabel,
            },
          ],
          jsonOutput: {
            targetType: ev.step.targetType,
            targetId: ev.step.targetId,
            providerId: ev.step.providerId,
            model: ev.step.model,
            dynamicAppend: true,
          },
        };
        const newEdges: GridEdge[] =
          depNodeIds.length > 0
            ? depNodeIds.map((from) => ({ from, to: newNodeId }))
            : managerNode
              ? [{ from: managerNode.id, to: newNodeId }]
              : [];
        return {
          ...t,
          nodes: [...t.nodes, appended],
          edges: [...t.edges, ...newEdges],
          openTabs: t.openTabs.includes(newNodeId) ? t.openTabs : [...t.openTabs, newNodeId],
        };
      });
    } else if (ev.type === "subagent_spawned") {
      const parentNodeId = resolveStepNodeId(taskId, ev.parentStepIndex);
      const newNodeId = `${taskId}_r${runSeqRef.current}_sub_${ev.stepIndex}`;
      stepNodeMapRef.current.set(ev.stepIndex, newNodeId);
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
        const depth = ev.step.depth ?? 1;
        const depthColors = ["#a855f7", "#06b6d4", "#ec4899", "#f59e0b", "#10b981"];
        const subNode: GridNode = {
          id: newNodeId,
          stepIndex: ev.stepIndex,
          name: ev.step.name,
          role: depth > 1 ? `Alt Ajan · Sv.${depth}` : "Alt Ajan · Dinamik",
          model: ev.step.targetLabel,
          targetType: ev.step.targetType,
          targetId: ev.step.targetId,
          providerId: ev.step.providerId,
          externalSessionId: ev.step.externalSessionId ?? null,
          turnCount: 1,
          color: depthColors[(depth - 1) % depthColors.length],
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
              name: depth > 1 ? `Alt Ajan Açıldı (Sv.${depth})` : "Alt Ajan Açıldı",
              tool: "subagent.spawn",
              duration: "0ms",
              status: "done",
              detail: ev.step.targetLabel,
            },
          ],
          jsonOutput: {
            parentStepIndex: ev.parentStepIndex,
            depth,
            targetType: ev.step.targetType,
            targetId: ev.step.targetId,
            providerId: ev.step.providerId,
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
    } else if (ev.type === "subagent_continued") {
      const parentNodeId = resolveStepNodeId(taskId, ev.parentStepIndex);
      const childNodeId = resolveStepNodeId(taskId, ev.stepIndex);
      const tNow = nowFull();
      updateTask(taskId, (t) => {
        const parentName = t.nodes.find((n) => n.id === parentNodeId)?.name ?? "Üst Ajan";
        return {
          ...t,
          nodes: t.nodes.map((n) =>
            n.id === childNodeId
              ? {
                  ...n,
                  status: "idle",
                  turnCount: ev.turn,
                  systemPrompt: ev.instruction,
                  messages: [
                    ...n.messages,
                    {
                      from: parentName,
                      to: n.name,
                      time: tNow,
                      type: "handoff",
                      text: ev.instruction,
                    },
                  ],
                  steps: [
                    ...n.steps,
                    {
                      name: `Üst Ajan Devam İstedi (Tur #${ev.turn})`,
                      tool: "subagent.continue",
                      duration: "…",
                      status: "running",
                      detail: ev.instruction.slice(0, 140),
                    },
                  ],
                }
              : n,
          ),
        };
      });
    } else if (ev.type === "step_waiting") {
      const nodeId = resolveStepNodeId(taskId, ev.stepIndex);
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
    } else if (ev.type === "step_session") {
      const nodeId = ev.existingNodeId || resolveStepNodeId(taskId, ev.stepIndex);
      updateTask(taskId, (t) => ({
        ...t,
        nodes: t.nodes.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                externalSessionId: ev.externalSessionId,
                jsonOutput: {
                  ...n.jsonOutput,
                  externalSessionId: ev.externalSessionId,
                },
              }
            : n,
        ),
      }));
    } else if (ev.type === "step_start") {
      const nodeId = resolveStepNodeId(taskId, ev.stepIndex);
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
                  name: ev.step.action === "continue" ? "Oturum Devam Ediyor" : "Görev Yürütülüyor",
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
      const nodeId = resolveStepNodeId(taskId, ev.stepIndex);
      if (nodeId) appendCliLog(nodeId, "parsed", ev.text);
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
    } else if (ev.type === "step_activity") {
      const nodeId = resolveStepNodeId(taskId, ev.stepIndex);
      const line = ev.text.trim();
      if (line) {
        if (nodeId) appendCliLog(nodeId, "parsed", `[${nowFull()}] ${line}\n`);
        updateTask(taskId, (t) => ({
          ...t,
          nodes: t.nodes.map((n) => {
            if (n.id !== nodeId) return n;
            const msgs = [...n.messages];
            const last = msgs[msgs.length - 1];
            const ts = nowFull();
            const entry = `[${ts}] ${line}`;
            if (last && last.type === "thought" && last.to === "CLI Akışı") {
              const combined = `${last.text}\n${entry}`.slice(-8000);
              msgs[msgs.length - 1] = { ...last, time: ts, text: combined };
            } else {
              msgs.push({ from: n.name, to: "CLI Akışı", time: ts, type: "thought", text: entry });
            }
            const steps = n.steps.map((s, idx) =>
              idx === n.steps.length - 1 && s.status === "running"
                ? { ...s, detail: line.slice(0, 180) }
                : s,
            );
            return { ...n, messages: msgs, steps };
          }),
        }));
      }
    } else if (ev.type === "step_cli_chunk") {
      const nodeId = resolveStepNodeId(taskId, ev.stepIndex);
      if (nodeId) {
        appendCliLog(nodeId, "raw", ev.text);
        if (ev.stream === "stderr" && ev.text.trim()) {
          appendCliLog(nodeId, "parsed", `[stderr] ${ev.text}`);
        }
      }
    } else if (ev.type === "step_done") {
      const nodeId = resolveStepNodeId(taskId, ev.stepIndex);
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
      const nodeId = resolveStepNodeId(taskId, ev.stepIndex);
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
      const nodeId = resolveStepNodeId(taskId, ev.stepIndex);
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
      const nodeId = resolveStepNodeId(taskId, ev.stepIndex);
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
      setLiveStatusHint(null);
      managerPlanStartedAtRef.current = null;
      updateTask(taskId, (t) => ({
        ...t,
        status:
          ev.status === "completed" ? "done" : ev.status === "stopped" ? "stopped" : "error",
        updatedAt: nowShort(),
        nodes: t.nodes.map((n) =>
          n.status === "running" || n.status === "waiting"
            ? {
                ...n,
                status:
                  ev.status === "stopped"
                    ? "stopped"
                    : ev.status === "failed"
                      ? "error"
                      : "done",
              }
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
    const existingAgents = collectExistingGridAgents(activeTask);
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
    managerPlanStartedAtRef.current = Date.now();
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
    setManagerNodePlanning(
      taskId,
      "Yönetici Ajan müdahalenizi değerlendiriyor ve planı güncelliyor...",
      message,
    );

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamWithAutoReconnect(
        taskId,
        () =>
          interveneOrchestration(
            {
              studioSessionId: taskId,
              originalTask,
              intervention: message,
              priorSteps,
              existingAgents,
              workspaceDir: workspaceDir.trim() || undefined,
              presetId: activeTask.presetId || null,
              projectId: activeTask.projectId ?? null,
              ragEnabled,
              ...managerRequestFromKey(activeTask.orchestratorModelKey),
            },
            (ev) => handleOrchestrationEvent(taskId, ev),
            controller.signal,
          ),
        controller,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : "Müdahale çalıştırılamadı.";
        setError(msg);
        updateTask(taskId, (t) => ({
          ...t,
          status: "error",
          nodes: t.nodes.map((n) =>
            n.status === "running" || n.status === "waiting" ? { ...n, status: "error" } : n,
          ),
        }));
      }
    } finally {
      abortRef.current = null;
      activeRunIdRef.current = null;
      managerPlanStartedAtRef.current = null;
      setLiveStatusHint(null);
      setActiveRunId(null);
      setRunningTaskId(null);
      await loadMeta().catch(() => undefined);
    }
  }

  async function streamWithAutoReconnect(
    taskId: string,
    starter: () => Promise<void>,
    controller: AbortController,
  ): Promise<void> {
    try {
      await starter();
      return;
    } catch (firstErr) {
      if (controller.signal.aborted) {
        throw firstErr;
      }
      const backoffs = [800, 1600, 3000, 5000];
      let lastErr: unknown = firstErr;
      for (let i = 0; i < backoffs.length; i++) {
        if (controller.signal.aborted) return;
        await new Promise((r) => window.setTimeout(r, backoffs[i]));
        if (controller.signal.aborted) return;
        try {
          const cursor = runCursorRef.current[taskId];
          const runId = activeRunIdRef.current ?? cursor?.runId ?? null;
          const afterSeq = cursor && (!runId || cursor.runId === runId) ? cursor.lastSeq : 0;
          await attachStudioSessionStream(
            taskId,
            { afterSeq, runId },
            (ev) => handleOrchestrationEvent(taskId, ev),
            controller.signal,
          );
          return;
        } catch (retryErr) {
          lastErr = retryErr;
        }
      }
      throw lastErr;
    }
  }

  function cleanupOrphanedRunningSteps(taskId: string): void {
    const target = tasksRef.current.find((t) => t.id === taskId);
    if (!target) return;
    const hasOrphan =
      target.status === "running" ||
      target.nodes.some(
        (n) =>
          n.status === "running" ||
          n.status === "waiting" ||
          n.steps.some((st) => st.status === "running" || st.status === "waiting"),
      );
    if (!hasOrphan) return;

    updateTask(taskId, (t) => ({
      ...t,
      status: t.status === "running" ? "stopped" : t.status,
      nodes: t.nodes.map((n) => ({
        ...n,
        status: n.status === "running" || n.status === "waiting" ? "stopped" : n.status,
        steps: n.steps.map((st) =>
          st.status === "running" || st.status === "waiting"
            ? { ...st, status: "stopped" as NodeStatus }
            : st,
        ),
      })),
    }));
    pushToast(
      "info",
      "Önceki akış uygulama yeniden başladığı için kesildi; askıda kalan adımlar durduruldu olarak işaretlendi.",
    );
  }

  async function reattachSessionRun(taskId: string): Promise<void> {
    if (abortRef.current) return;
    try {
      const res = await fetchStudioSessionActiveRun(taskId);
      const run = res.run;
      if (!run) {
        cleanupOrphanedRunningSteps(taskId);
        return;
      }
      const saved = runCursorRef.current[taskId];
      const sameRun = saved && saved.runId === run.runId;
      const afterSeq = sameRun ? saved.lastSeq : 0;
      if (run.status !== "running" && run.lastSeq <= afterSeq) {
        cleanupOrphanedRunningSteps(taskId);
        return;
      }

      const snapshotTask = tasksRef.current.find((t) => t.id === taskId);
      if (snapshotTask) {
        const rebuilt = new Map<number, string>();
        for (const n of snapshotTask.nodes) {
          if (typeof n.stepIndex === "number" && n.stepIndex >= 0) {
            rebuilt.set(n.stepIndex, n.id);
          }
        }
        stepNodeMapRef.current = rebuilt;
      }

      activeRunIdRef.current = run.runId;
      setActiveRunId(run.runId);
      if (run.status === "running") {
        setRunningTaskId(taskId);
        updateTask(taskId, (t) => ({ ...t, status: "running" }));
        pushToast("info", "Arka plandaki canlı akışa yeniden bağlanıldı.");
      }

      const controller = new AbortController();
      abortRef.current = controller;
      try {
        await streamWithAutoReconnect(
          taskId,
          () =>
            attachStudioSessionStream(
              taskId,
              { afterSeq, runId: run.runId },
              (ev) => handleOrchestrationEvent(taskId, ev),
              controller.signal,
            ),
          controller,
        );
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        activeRunIdRef.current = null;
        setActiveRunId(null);
        setRunningTaskId(null);
        await loadMeta().catch(() => undefined);
      }
    } catch {
      // arka planda aktif çalışma yoksa sessizce geç
    }
  }

  reattachSessionRunRef.current = reattachSessionRun;

  function openManagedNewSession(opts: {
    title: string;
    initialTask: string;
    autoStart: boolean;
    contextSummary?: string;
  }) {
    const base = createBlankTask(tasksRef.current.length + 1, readySummary);
    const next: StudioTask = {
      ...base,
      workspaceDir: null,
      title: opts.title || "Yeni sohbet",
      subtitle: opts.initialTask ? opts.initialTask.slice(0, 56) : base.subtitle,
      chatMessages: [
        ...base.chatMessages,
        ...(opts.contextSummary
          ? [
              {
                sender: "Yönetici Ajan (Aktarılan Bağlam)",
                role: "agent" as const,
                time: nowShort(),
                text: opts.contextSummary,
              },
            ]
          : []),
      ],
    };
    setTasks((prev) => [next, ...prev]);
    setActiveTaskId(next.id);
    onWorkspaceChange("");
    onChangeSecondaryView(null);
    setShowChatPanel(true);

    const promptToRun = opts.contextSummary
      ? `[Önceki Oturumdan Aktarılan Bağlam]:\n${opts.contextSummary}\n\n[Görev]:\n${opts.initialTask}`
      : opts.initialTask;

    if (opts.autoStart && opts.initialTask.trim()) {
      setPendingAutoStart({ taskId: next.id, prompt: promptToRun });
      pushToast("success", `Yeni sohbet açıldı ve görev başlatılıyor: "${next.title}"`);
    } else {
      if (opts.initialTask) {
        setChatInput(opts.initialTask);
      }
      pushToast("success", `Yeni sohbet penceresi açıldı: "${next.title}"`);
      window.setTimeout(() => chatInputRef.current?.focus(), 60);
    }
  }

  useEffect(() => {
    if (!pendingAutoStart) return;
    if (runningTaskId) return;
    if (activeTaskId !== pendingAutoStart.taskId) return;
    const queued = pendingAutoStart;
    setPendingAutoStart(null);
    void runActiveTask(queued.prompt);
  }, [pendingAutoStart, runningTaskId, activeTaskId]);

  async function runActiveTask(promptOverride?: string) {
    if (!activeTask) return;
    const text = (promptOverride ?? chatInput).trim();

    // Çalışırken mesaj gönderildiyse mevcut tüm ajanları zorla öldürmeden canlı Yönetici Ajan'a ilet
    if (runningTaskId === activeTask.id && text) {
      const liveRunId = activeRunIdRef.current;
      if (liveRunId) {
        setChatInput("");
        const tShort = nowShort();
        updateTask(activeTask.id, (t) => ({
          ...t,
          chatMessages: [
            ...t.chatMessages,
            { sender: "Kullanıcı (Canlı)", role: "user", time: tShort, text },
          ],
        }));
        try {
          await sendActiveRunMessage(liveRunId, text);
          return;
        } catch {
          // Aktif koşu tam o anda kapandıysa müdahale akışına düş
        }
      }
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
    const existingAgents = collectExistingGridAgents(activeTask);
    const hasExistingWorkers = existingAgents.length > 0;
    const explicitPlan =
      !text && activeTask.plan
        ? activeTask.plan
        : text && !hasExistingWorkers && activeTask.plan?.task === text
          ? activeTask.plan
          : undefined;

    if (!explicitPlan && !text) {
      setError("Çalıştırmak için Görev Sohbeti alanına bir talimat yazın.");
      return;
    }

    setError(null);
    setRunningTaskId(taskId);
    managerPlanStartedAtRef.current = Date.now();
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
    setManagerNodePlanning(
      taskId,
      hasExistingWorkers
        ? `Yönetici Ajan isteği analiz ediyor (${existingAgents.length} mevcut ajan değerlendiriliyor)...`
        : "Yönetici Ajan görevi analiz ediyor ve çalışma planını oluşturuyor...",
      text || undefined,
    );

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamWithAutoReconnect(
        taskId,
        () =>
          executePlan(
            explicitPlan
              ? {
                  studioSessionId: taskId,
                  plan: explicitPlan,
                  existingAgents: hasExistingWorkers ? existingAgents : undefined,
                  workspaceDir: workspaceDir.trim() || undefined,
                  projectId: activeTask.projectId ?? null,
                  ragEnabled,
                }
              : {
                  studioSessionId: taskId,
                  task: text,
                  existingAgents: hasExistingWorkers ? existingAgents : undefined,
                  workspaceDir: workspaceDir.trim() || undefined,
                  presetId: activeTask.presetId || null,
                  projectId: activeTask.projectId ?? null,
                  ragEnabled,
                  ...managerRequestFromKey(activeTask.orchestratorModelKey),
                },
            (ev) => handleOrchestrationEvent(taskId, ev),
            controller.signal,
          ),
        controller,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : "Akış çalıştırılamadı.";
        setError(msg);
        updateTask(taskId, (t) => ({
          ...t,
          status: "error",
          nodes: t.nodes.map((n) =>
            n.status === "running" || n.status === "waiting" ? { ...n, status: "error" } : n,
          ),
        }));
      }
    } finally {
      abortRef.current = null;
      activeRunIdRef.current = null;
      managerPlanStartedAtRef.current = null;
      setLiveStatusHint(null);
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
          nodeId: node.id,
          nodeName: node.name,
          role: node.role,
          systemPrompt: node.systemPrompt,
          agentId: node.agentId ?? null,
          providerId: wantsAuto ? null : (matchedOpt?.providerId ?? node.providerId ?? null),
          model: wantsAuto ? "auto" : (matchedOpt?.model ?? node.model),
          externalSessionId: node.externalSessionId ?? null,
          conversationHistory: extractConversationHistory(node),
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
                n.id === nodeId
                  ? { ...n, model: ev.resolvedModel, turnCount: (n.turnCount ?? 1) + (n.messages.some((m) => m.type === "output" && m.text.trim()) ? 1 : 0) }
                  : n,
              ),
            }));
          } else if (ev.type === "session") {
            updateTask(taskId, (t) => ({
              ...t,
              nodes: t.nodes.map((n) =>
                n.id === nodeId
                  ? {
                      ...n,
                      externalSessionId: ev.sessionId,
                      jsonOutput: { ...n.jsonOutput, externalSessionId: ev.sessionId },
                    }
                  : n,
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
    if (!name || creatingProjectBusy) return;
    setError(null);
    setCreatingProjectBusy(true);
    try {
      const res = await createProject({
        name,
        color: newProjectColor,
        icon: newProjectIcon || undefined,
        workspaceDir: workspaceDir.trim() || null,
      });
      setProjects((prev) => [res.project, ...prev]);
      setNewProjectName("");
      setNewProjectIcon("");
      setCreatingProject(false);
      if (activeTask && !activeTask.projectId) {
        updateTask(activeTask.id, (t) => ({ ...t, projectId: res.project.id }));
      }
      pushToast("success", `"${res.project.name}" projesi oluşturuldu.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Proje oluşturulamadı.");
    } finally {
      setCreatingProjectBusy(false);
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

  function handleSidebarResizePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsResizingSidebar(true);

    const onMove = (ev: PointerEvent) => {
      const maxW = Math.min(MAX_SIDEBAR_WIDTH, Math.floor(window.innerWidth * 0.45));
      const nextW = Math.min(maxW, Math.max(MIN_SIDEBAR_WIDTH, Math.round(ev.clientX)));
      setSidebarWidth(nextW);
    };

    const onUp = () => {
      setIsResizingSidebar(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function handleChatResizePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsResizingChat(true);

    const onMove = (ev: PointerEvent) => {
      const maxW = Math.min(680, Math.floor(window.innerWidth * 0.55));
      const nextW = Math.min(maxW, Math.max(320, Math.round(window.innerWidth - ev.clientX)));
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
    window.requestAnimationFrame(() => {
      if (canvasScrollRef.current) {
        canvasScrollRef.current.scrollLeft = Math.max(0, CANVAS_PAD_LEFT - 32);
        canvasScrollRef.current.scrollTop = 0;
      }
    });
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
      const nx = Math.max(-CANVAS_PAD_LEFT + 40, Math.round((origX + dx) / 10) * 10);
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

  const sortTasksByActivity = useCallback((list: StudioTask[]) => {
    return [...list].sort((a, b) => {
      const aLive = a.status === "running" || a.status === "waiting" ? 1 : 0;
      const bLive = b.status === "running" || b.status === "waiting" ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      const aTs = a.lastActivityTs ?? 0;
      const bTs = b.lastActivityTs ?? 0;
      if (aTs !== bTs) return bTs - aTs;
      return 0;
    });
  }, []);

  const filteredTasks = tasks.filter((t) => {
    const q = searchQuery.toLowerCase().trim();
    const matchesSearch =
      !q ||
      t.title.toLowerCase().includes(q) ||
      t.subtitle.toLowerCase().includes(q);
    if (!matchesSearch) return false;
    if (taskStatusFilter === "active") return t.status === "running" || t.status === "waiting";
    if (taskStatusFilter === "done") return t.status === "done";
    return true;
  });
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

  const CANVAS_PAD_LEFT = 600;
  const CANVAS_PAD_RIGHT = 720;

  const canvasDimensions = useMemo(() => {
    const nodes = activeTask?.nodes ?? [];
    const minX = nodes.reduce((acc, n) => Math.min(acc, n.x), 0);
    const maxX = nodes.reduce((acc, n) => Math.max(acc, n.x + NODE_W), 1100);
    const maxY = nodes.reduce((acc, n) => Math.max(acc, n.y + NODE_H), 600);
    const offsetX = Math.max(CANVAS_PAD_LEFT, Math.ceil(Math.max(0, -minX) + CANVAS_PAD_LEFT));
    return {
      offsetX,
      width: Math.max(2400, offsetX + maxX + CANVAS_PAD_RIGHT),
      height: Math.max(960, maxY + 360),
    };
  }, [activeTask?.nodes]);

  useEffect(() => {
    const scroller = canvasScrollRef.current;
    if (!scroller) return;
    scroller.scrollLeft = Math.max(0, Math.round(canvasDimensions.offsetX * canvasZoom - 32));
  }, [activeTaskId]);

  return (
    <div
      className={`studio-root${isResizing ? " is-resizing" : ""}${isResizingChat || isResizingSidebar ? " is-resizing-x" : ""}`}
    >
      {/* TOP GLOBAL BAR */}
      <header className="studio-topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="icon-btn"
            title="Görev Panelini Aç/Kapat (Ctrl+B)"
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <MenuIcon />
          </button>
          {!embeddedInShell && (
            <img
              src="/agentic-studio-icon.svg"
              alt="Agentic Studio"
              className="studio-logo"
            />
          )}
          <div className="topbar-crumb">
            <span className="topbar-crumb-title">
              {embeddedInShell ? "Stüdyo" : "Agentic Studio"}
            </span>
            <span className="topbar-crumb-sep">/</span>
            <span className="topbar-crumb-task">
              {secondaryView
                ? (
                    {
                      memory: "Yetenek & Performans",
                      agents: "Ajanlar",
                      providers: "Sağlayıcılar",
                      "cli-tools": "CLI",
                      compare: "Karşılaştır",
                      workflows: "İş Akışları",
                      rag: "RAG",
                      assistant: "Asistan",
                      security: "Güvenlik",
                      hooks: "Hook Yönetimi",
                      ops: "Operasyon",
                    } as Record<string, string>
                  )[secondaryView] ?? secondaryView
                : activeTask?.title}
            </span>
          </div>
          {embeddedInShell && (
            <WorkspaceChip value={workspaceDir} onChange={handleWorkspaceDirChange} />
          )}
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
            (() => {
              const activePreset =
                presets.find((p) => p.id === (activeTask?.presetId ?? "builtin-preset-auto")) ?? null;
              const presetAllowsCli = !activePreset || activePreset.allowedChannels.includes("cli");
              const orchestratorModelOptions = presetAllowsCli
                ? modelOptions
                : modelOptions.filter((option) => !option.providerId.startsWith("cli:"));
              const currentModelKey = activeTask?.orchestratorModelKey ?? "auto";
              const effectiveModelKey =
                currentModelKey === "auto" ||
                orchestratorModelOptions.some((option) => option.key === currentModelKey)
                  ? currentModelKey
                  : "auto";
              return (
            <>
              <OrchestrationConfigPopover
                presets={presets}
                activePresetId={activeTask?.presetId ?? "builtin-preset-auto"}
                modelOptions={modelOptions}
                orchestratorSettings={orchestratorSettings}
                currentModelKey={effectiveModelKey}
                cliTools={cliTools}
                disabled={Boolean(runningTaskId) || planning}
                autoLabel={resolveAutoManagerLabel(orchestratorSettings, orchestratorModelOptions)}
                onSelectPreset={(nextPresetId) => {
                  if (!activeTask) return;
                  const nextPreset = presets.find((p) => p.id === nextPresetId) ?? null;
                  const nextAllowsCli = !nextPreset || nextPreset.allowedChannels.includes("cli");
                  updateTask(activeTask.id, (t) => ({
                    ...t,
                    presetId: nextPresetId,
                    orchestratorModelKey:
                      !nextAllowsCli && t.orchestratorModelKey.startsWith("cli:")
                        ? "auto"
                        : t.orchestratorModelKey,
                  }));
                }}
                onSelectModel={(nextKey) =>
                  activeTask &&
                  updateTask(activeTask.id, (t) => ({ ...t, orchestratorModelKey: nextKey }))
                }
              />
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
              {!embeddedInShell && (
                <button
                  type="button"
                  className="icon-btn"
                  title="Klavye Kısayolları (Ctrl+/)"
                  onClick={() => setShortcutsOpen(true)}
                >
                  ?
                </button>
              )}
              {topRightSlot}
            </>
              );
            })()
          )}
        </div>
      </header>

      {/* MAIN BODY */}
      <div className="studio-body">
        {/* LEFT TASKS / CHATS SIDEBAR (Üzerine gelince açılır; ☰ / Ctrl+B / 📌 ile sabitlenir) */}
        {!sidebarOpen && (
          <div
            className={`sidebar-hover-rail ${activeCount > 0 ? "has-active" : ""}`}
            onMouseEnter={openHoverSidebar}
            onClick={openHoverSidebar}
            title="Görevler ve Projeler (üzerine gelin veya Ctrl+B ile sabitleyin)"
            aria-label="Görevler panelini aç"
          >
            <div className="sidebar-hover-pill" />
            {activeCount > 0 && <span className="status-dot running" />}
          </div>
        )}

        {(sidebarOpen || sidebarHovered || Boolean(sessionMenu) || Boolean(projectMenu) || creatingProject) && (
          <>
            <aside
              className={sidebarOpen ? "tasks-sidebar is-pinned" : "tasks-sidebar is-hover-overlay"}
              style={{ width: sidebarWidth }}
              onMouseEnter={openHoverSidebar}
              onMouseLeave={() => {
                if (!sidebarOpen && !sessionMenu && !projectMenu && !creatingProject) {
                  scheduleCloseHoverSidebar();
                }
              }}
            >
            <div className="sidebar-top">
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <button
                  type="button"
                  className="studio-btn primary new-task-btn"
                  style={{ flex: 1 }}
                  onClick={handleCreateTask}
                >
                  + Yeni Görev / Sohbet
                </button>
                <button
                  type="button"
                  className={`icon-btn ${sidebarOpen ? "active" : ""}`}
                  title={sidebarOpen ? "Paneli serbest bırak (üzerine gelince açılsın)" : "Sol paneli sabitle (Ctrl+B)"}
                  onClick={() => setSidebarOpen((v) => !v)}
                  style={{
                    borderColor: sidebarOpen ? "var(--accent-border)" : "var(--border-default)",
                    background: sidebarOpen ? "var(--accent-soft)" : "var(--surface-2)",
                  }}
                >
                  📌
                </button>
              </div>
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
              <div style={{ display: "flex", gap: 4 }}>
                {(
                  [
                    ["all", "Tümü"],
                    ["active", "Aktif"],
                    ["done", "Biten"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`ui-btn ui-btn--sm ${taskStatusFilter === id ? "ui-btn--primary" : "ui-btn--ghost"}`}
                    style={{ flex: 1, minHeight: 25, fontSize: 11.5 }}
                    onClick={() => setTaskStatusFilter(id)}
                  >
                    {label}
                  </button>
                ))}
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
                  className="project-create-input"
                  autoFocus
                  value={newProjectName}
                  disabled={creatingProjectBusy}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="Proje adı (örn. Ödeme API)..."
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleCreateProject();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setCreatingProject(false);
                    }
                  }}
                />
                <div className="project-icon-picker-grid" role="radiogroup" aria-label="Proje ikonu">
                  {PROJECT_ICONS.map((item) => {
                    const effectiveIcon = resolveProjectIcon(newProjectIcon, newProjectName, workspaceDir);
                    const isSelected = effectiveIcon === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        title={item.label}
                        className={isSelected ? "project-icon-option active" : "project-icon-option"}
                        style={isSelected ? { color: newProjectColor, borderColor: newProjectColor } : undefined}
                        onClick={() => setNewProjectIcon(item.id)}
                      >
                        <ProjectIconGlyph id={item.id} />
                      </button>
                    );
                  })}
                </div>
                <div className="project-create-footer">
                  <div className="project-color-list" role="radiogroup" aria-label="Proje rengi">
                    {PROJECT_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        role="radio"
                        aria-checked={newProjectColor === c}
                        aria-label={`Renk ${c}`}
                        className={
                          newProjectColor === c
                            ? "project-color-swatch active"
                            : "project-color-swatch"
                        }
                        onClick={() => setNewProjectColor(c)}
                        style={{ background: c }}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    className="studio-btn primary project-create-submit"
                    disabled={!newProjectName.trim() || creatingProjectBusy}
                    onClick={() => void handleCreateProject()}
                  >
                    {creatingProjectBusy ? "Oluşturuluyor..." : "Oluştur"}
                  </button>
                </div>
              </div>
            )}

            <div className="task-list">
              {/* Projesiz görevler her zaman en üstte */}
              {(() => {
                const ungrouped = sortTasksByActivity(
                  filteredTasks.filter(
                    (t) => !t.projectId || !projects.some((p) => p.id === t.projectId),
                  ),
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

              {projects.map((proj) => {
                const projTasks = sortTasksByActivity(
                  filteredTasks.filter((t) => t.projectId === proj.id),
                );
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
                        <span className="project-flag-chevron" aria-hidden="true">
                          {collapsed ? "▸" : "▾"}
                        </span>
                        <ProjectIcon
                          icon={proj.icon}
                          name={proj.name}
                          workspaceDir={proj.workspaceDir}
                          color={proj.color}
                          size="md"
                        />
                        <strong className="project-flag-name">
                          {proj.name}
                        </strong>
                        <span className="muted project-flag-count">({projTasks.length})</span>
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

              {filteredTasks.length === 0 && (
                <div className="small muted" style={{ textAlign: "center", padding: 14 }}>
                  Eşleşen görev bulunamadı.
                </div>
              )}
            </div>

            {!embeddedInShell && (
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
                className={secondaryView === "hooks" ? "sidebar-mini-btn active" : "sidebar-mini-btn"}
                onClick={() => onChangeSecondaryView(secondaryView === "hooks" ? null : "hooks")}
              >
                Hook'lar
              </button>
              <button
                type="button"
                className={secondaryView === "ops" ? "sidebar-mini-btn active" : "sidebar-mini-btn"}
                onClick={() => onChangeSecondaryView(secondaryView === "ops" ? null : "ops")}
              >
                Operasyon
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
            )}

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
            {sidebarOpen && (
            <div
              className={isResizingSidebar ? "sidebar-resize-handle resizing" : "sidebar-resize-handle"}
              title="Sol menü genişliğini ayarlamak için sürükleyin (çift tıkla: varsayılan)"
              onPointerDown={handleSidebarResizePointerDown}
              onDoubleClick={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
            >
              <div className="sidebar-resize-pill" />
            </div>
            )}
          </>
        )}

        {/* RIGHT WORKSPACE */}
        {secondaryView === "memory" ? (
          <div className="secondary-panel-wrap">
            <MemoryPanel
              profiles={profiles}
              domainLabels={domainLabels}
              onRefresh={loadMeta}
              onBackToCanvas={() => onChangeSecondaryView(null)}
            />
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
              {paletteOpen && (() => {
                const q = paletteSearch.trim().toLowerCase();
                const indexed = agents.map((ag, idx) => ({ ag, idx }));
                const filtered = q
                  ? indexed.filter(
                      ({ ag }) =>
                        ag.name.toLowerCase().includes(q) ||
                        ag.role.toLowerCase().includes(q) ||
                        (ag.model ?? "auto").toLowerCase().includes(q),
                    )
                  : indexed;
                const customAgents = filtered.filter(({ ag }) => !ag.id.startsWith("builtin-"));
                const builtinAgents = filtered.filter(({ ag }) => ag.id.startsWith("builtin-"));
                const hasBothGroups = customAgents.length > 0 && builtinAgents.length > 0;
                const activeCountByAgentId = new Map<string, number>();
                for (const node of activeTask?.nodes ?? []) {
                  if (node.agentId) {
                    activeCountByAgentId.set(
                      node.agentId,
                      (activeCountByAgentId.get(node.agentId) ?? 0) + 1,
                    );
                  }
                }

                const getInitials = (name: string) => {
                  const parts = name.trim().split(/\s+/).filter(Boolean);
                  if (parts.length >= 2) {
                    return (parts[0][0] + parts[1][0]).toLocaleUpperCase("tr-TR");
                  }
                  return name.trim().slice(0, 2).toLocaleUpperCase("tr-TR") || "AJ";
                };

                const renderAgentCard = ({ ag, idx }: { ag: Agent; idx: number }) => {
                  const color = colorForAgent(ag.id, idx);
                  const activeCount = activeCountByAgentId.get(ag.id) ?? 0;
                  const modelLabel = ag.model
                    ? ag.model.length > 18
                      ? `${ag.model.slice(0, 17)}…`
                      : ag.model
                    : "Auto";
                  return (
                    <button
                      key={ag.id}
                      type="button"
                      className="palette-card"
                      style={{ "--agent-accent": color } as React.CSSProperties}
                      onClick={() => addAgentFromPalette(ag, idx)}
                      title={`${ag.name} — ${ag.role} (Tuvale eklemek için tıkla)`}
                    >
                      <span
                        className="palette-avatar"
                        style={{
                          color,
                          backgroundColor: `${color}1f`,
                          borderColor: `${color}45`,
                        }}
                      >
                        {getInitials(ag.name)}
                      </span>
                      <div className="palette-card-body">
                        <div className="palette-card-top">
                          <span className="palette-card-name">{ag.name}</span>
                          {activeCount > 0 && (
                            <span
                              className="palette-count-pill"
                              title={`Tuvalde ${activeCount} adet`}
                            >
                              ×{activeCount}
                            </span>
                          )}
                        </div>
                        <div className="palette-card-role">{ag.role}</div>
                        <div className="palette-card-meta">
                          <span className="palette-meta-chip">{modelLabel}</span>
                          {ag.tools.length > 0 && (
                            <span className="palette-meta-chip muted">
                              {ag.tools.length} araç
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="palette-add-badge" aria-hidden="true">
                        +
                      </span>
                    </button>
                  );
                };

                return (
                  <aside className="node-palette" aria-label="Ajan Paleti">
                    <div className="palette-head">
                      <div className="palette-head-title-wrap">
                        <div className="palette-head-row">
                          <span className="palette-title">Ajan Paleti</span>
                          <span className="palette-total-badge">{agents.length}</span>
                        </div>
                        <span className="palette-subtitle">
                          Tuvale eklemek için ajana tıklayın
                        </span>
                      </div>
                      <button
                        type="button"
                        className="icon-btn palette-close-btn"
                        title="Kapat (Esc)"
                        onClick={() => setPaletteOpen(false)}
                      >
                        ×
                      </button>
                    </div>

                    <div className="palette-search-wrap">
                      <span className="palette-search-icon" aria-hidden="true">
                        <SearchIcon size={14} />
                      </span>
                      <input
                        type="text"
                        className="palette-search-input"
                        placeholder="Ajan, rol veya model ara..."
                        value={paletteSearch}
                        onChange={(e) => setPaletteSearch(e.target.value)}
                      />
                      {paletteSearch && (
                        <button
                          type="button"
                          className="palette-search-clear"
                          title="Temizle"
                          onClick={() => setPaletteSearch("")}
                        >
                          ×
                        </button>
                      )}
                    </div>

                    <div className="palette-list">
                      {filtered.length === 0 ? (
                        <div className="palette-empty">
                          <span>&ldquo;{paletteSearch}&rdquo; ile eşleşen ajan yok.</span>
                        </div>
                      ) : hasBothGroups ? (
                        <>
                          <div className="palette-group-label">
                            Özel Ajanlar ({customAgents.length})
                          </div>
                          {customAgents.map(renderAgentCard)}
                          <div className="palette-group-label">
                            Yerleşik Ajanlar ({builtinAgents.length})
                          </div>
                          {builtinAgents.map(renderAgentCard)}
                        </>
                      ) : (
                        filtered.map(renderAgentCard)
                      )}
                    </div>

                    <div className="palette-foot">
                      <button
                        type="button"
                        className="palette-manage-btn"
                        onClick={() => {
                          setPaletteOpen(false);
                          onChangeSecondaryView("agents");
                        }}
                      >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <SettingsIcon size={14} />
                          <span>Ajanları ve Kuralları Yönet</span>
                        </span>
                        <span className="palette-manage-arrow">→</span>
                      </button>
                      <div className="palette-tip">
                        Sağ tıkla: çalıştır · bağla · düzeltme turu · sil
                      </div>
                    </div>
                  </aside>
                );
              })()}

              <div
                ref={canvasScrollRef}
                className={isPanningCanvas ? "dot-grid-scroll is-panning" : "dot-grid-scroll"}
                onWheel={handleCanvasWheel}
                onPointerDown={handleCanvasPointerDown}
              >
                <div
                  className="grid-canvas-sizer"
                  style={{
                    width: Math.round(canvasDimensions.width * canvasZoom),
                    height: Math.round(canvasDimensions.height * canvasZoom),
                  }}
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
                        const x1 = src.x + canvasDimensions.offsetX + NODE_W;
                        const y1 = src.y + NODE_H / 2;
                        const x2 = dst.x + canvasDimensions.offsetX;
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
                        style={{ left: node.x + canvasDimensions.offsetX, top: node.y }}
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
                              {node.externalSessionId ? "● Oturum · " : ""}
                              {(node.turnCount ?? 1) > 1 ? `Tur #${node.turnCount} · ` : ""}
                              {node.messages.length} mesaj · {node.steps.length} adım
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  </div>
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
                        {(["messages", "details", "steps", "cli", "json"] as const).map((sub) => (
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
                                  : sub === "cli"
                                    ? "Canlı CLI"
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

                          {isManagerNode(activeNode) && (() => {
                            const mgrPreset =
                              presets.find((p) => p.id === (activeTask.presetId ?? "builtin-preset-auto")) ?? null;
                            const mgrAllowsCli = !mgrPreset || mgrPreset.allowedChannels.includes("cli");
                            const mgrModelOptions = mgrAllowsCli
                              ? modelOptions
                              : modelOptions.filter((o) => !o.providerId.startsWith("cli:"));
                            const mgrEffectiveKey =
                              activeTask.orchestratorModelKey === "auto" ||
                              mgrModelOptions.some((o) => o.key === activeTask.orchestratorModelKey)
                                ? activeTask.orchestratorModelKey
                                : "auto";
                            return (
                            <div className="agent-section-card">
                              <span className="agent-section-title">Yönetici Modeli</span>
                              <p className="small muted">
                                Sonraki planlama adımları seçtiğiniz modele ve aktif preset kurallarına göre yürütülür.
                              </p>
                              <select
                                className="studio-select"
                                value={mgrEffectiveKey}
                                disabled={Boolean(runningTaskId) || planning}
                                onChange={(e) => {
                                  const key = e.target.value;
                                  const label =
                                    key === "auto"
                                      ? `Auto · ${resolveAutoManagerLabel(orchestratorSettings, mgrModelOptions)}`
                                      : (mgrModelOptions.find((o) => o.key === key)?.label ?? key);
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
                                  Auto · {resolveAutoManagerLabel(orchestratorSettings, mgrModelOptions)}
                                </option>
                                {mgrModelOptions.map((option) => (
                                  <option key={option.key} value={option.key}>
                                    {option.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                            );
                          })()}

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
                      ) : activeTask.detailSubTab === "cli" ? (
                        (() => {
                          void cliLogTick;
                          const entry = cliLogsByNodeRef.current.get(activeNode.id) ?? { parsed: "", raw: "" };
                          const text = cliRawMode ? entry.raw : entry.parsed;
                          return (
                            <div className="json-box-wrap">
                              <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", marginBottom: 6 }}>
                                <button
                                  type="button"
                                  className="studio-btn"
                                  onClick={() => setCliRawMode((v) => !v)}
                                >
                                  {cliRawMode ? "Görünüm: Ham (Raw)" : "Görünüm: Okunabilir"}
                                </button>
                                <button
                                  type="button"
                                  className="studio-btn"
                                  onClick={() => {
                                    cliLogsByNodeRef.current.delete(activeNode.id);
                                    setCliLogTick((v) => v + 1);
                                  }}
                                >
                                  Temizle
                                </button>
                                <button
                                  type="button"
                                  className="studio-btn"
                                  onClick={() => void copyText(`cli-${activeNode.id}`, text)}
                                >
                                  {copiedKey === `cli-${activeNode.id}` ? "Kopyalandı ✓" : "Kopyala"}
                                </button>
                              </div>
                              <pre className="json-box" style={{ maxHeight: 340, overflow: "auto", whiteSpace: "pre-wrap" }}>
                                {text ||
                                  (activeNode.status === "running"
                                    ? "CLI çıktısı bekleniyor..."
                                    : "Bu ajan için henüz canlı CLI çıktısı kaydedilmedi.")}
                              </pre>
                            </div>
                          );
                        })()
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
                onDoubleClick={() => setChatPanelWidth(420)}
              >
                <div className="chat-resize-pill" />
              </div>
              <aside className="task-chat-panel" style={{ width: chatPanelWidth }}>
              <div className="task-chat-panel-head">
                <div className="task-chat-head-title">
                  <strong className="task-chat-title">💬 Görev Sohbeti</strong>
                  <span className="pill-tag">{activeTask.chatMessages.length}</span>
                  {activeProject && (
                    <button
                      type="button"
                      className="project-flag-badge task-chat-project-badge"
                      title={`Proje karar hafızasını aç: ${activeProject.name}`}
                      onClick={() => void openProjectDecisions(activeProject)}
                      style={{ borderColor: activeProject.color }}
                    >
                      <ProjectIcon
                        icon={activeProject.icon}
                        name={activeProject.name}
                        workspaceDir={activeProject.workspaceDir}
                        color={activeProject.color}
                        size="sm"
                      />
                      <span className="task-chat-project-badge-name">{activeProject.name}</span>
                    </button>
                  )}
                </div>
                <div className="task-chat-head-actions">
                  <button
                    type="button"
                    className="studio-btn chat-head-btn"
                    title="Sohbeti ve ajan çıktılarını Markdown (.md) olarak dışa aktar"
                    onClick={() => void handleExportActiveTask()}
                  >
                    ↓ MD
                  </button>
                  <button
                    type="button"
                    className="icon-btn chat-head-close"
                    title="Paneli Gizle"
                    onClick={() => setShowChatPanel(false)}
                  >
                    ×
                  </button>
                </div>
              </div>
              {exportNotice && <div className="chat-export-banner">{exportNotice}</div>}

              <div className="task-chat-messages">
                {activeTask.chatMessages.map((m, idx) => (
                  <div key={idx} className={`chat-row ${m.role}`}>
                    <div className={`chat-bubble ${m.role}`}>
                      <div className="chat-bubble-meta">
                        <strong className="chat-bubble-sender">{m.sender}</strong>
                        <span className="chat-bubble-meta-right">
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
                      <div className="chat-bubble-body">{m.text}</div>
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

                {runningTaskId === activeTask.id && (
                  <div className="chat-row agent">
                    <div
                      className="chat-bubble agent"
                      style={{
                        borderColor: "rgba(245, 158, 11, 0.45)",
                        background: "rgba(245, 158, 11, 0.08)",
                      }}
                    >
                      <div className="chat-bubble-meta">
                        <strong className="chat-bubble-sender" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <span className="status-dot running" />
                          {activeTask.nodes.find((n) => n.status === "running")?.name ?? "Yönetici Ajan"}
                        </strong>
                        <span className="chat-bubble-meta-right">
                          <span style={{ color: "#fbbf24" }}>Çalışıyor…</span>
                        </span>
                      </div>
                      <div className="chat-bubble-body">
                        {liveStatusHint ??
                          (() => {
                            const activeNames = activeTask.nodes
                              .filter((n) => n.status === "running" || n.status === "waiting")
                              .map((n) => n.name);
                            return activeNames.length > 0
                              ? `${activeNames.join(", ")} üzerinde işlem sürüyor...`
                              : "Yönetici Ajan görevi işliyor...";
                          })()}
                      </div>
                    </div>
                  </div>
                )}

                <div ref={chatMessagesEndRef} />
              </div>

              {pendingManagerApprovals
                .filter((item) => item.taskId === activeTask.id)
                .map((item) => (
                  <div
                    key={item.approvalId}
                    className="manager-approval-card"
                    style={{
                      margin: "0 12px 10px",
                      padding: "10px 12px",
                      borderRadius: 10,
                      border: "1px solid rgba(245, 158, 11, 0.45)",
                      background: "rgba(245, 158, 11, 0.08)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <strong style={{ fontSize: 12.5 }}>
                        ⏳{" "}
                        {item.action.type === "open_new_chat"
                          ? "Yönetici Ajan · Yeni Sohbet Açma Onayı"
                          : `Yönetici Ajan · ${item.action.agentName} Talimat Değişikliği`}
                      </strong>
                    </div>
                    <div className="muted small" style={{ lineHeight: 1.4 }}>
                      {item.action.reason}
                    </div>
                    {item.action.type === "open_new_chat" ? (
                      <div className="small">
                        <strong>Başlık:</strong> {item.action.title}
                        {item.action.initialMessage && (
                          <div className="muted" style={{ marginTop: 4 }}>
                            <strong>Başlangıç mesajı:</strong> {item.action.initialMessage}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div
                        className="small"
                        style={{
                          maxHeight: 140,
                          overflowY: "auto",
                          padding: "6px 8px",
                          borderRadius: 6,
                          background: "rgba(0, 0, 0, 0.2)",
                          whiteSpace: "pre-wrap",
                          fontFamily: "inherit",
                        }}
                      >
                        <div className="muted" style={{ marginBottom: 4 }}>
                          Yeni talimat ({item.action.agentName}):
                        </div>
                        {item.action.newSystemPrompt}
                      </div>
                    )}
                    <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                      <button
                        type="button"
                        className="studio-btn danger-btn"
                        disabled={item.busy}
                        onClick={() => void handleResolveManagerApproval(item.approvalId, false)}
                      >
                        Reddet
                      </button>
                      <button
                        type="button"
                        className="studio-btn primary"
                        disabled={item.busy}
                        onClick={() => void handleResolveManagerApproval(item.approvalId, true)}
                      >
                        {item.busy ? "İşleniyor…" : "Onayla"}
                      </button>
                    </div>
                  </div>
                ))}

              {pendingTaskQuestions
                .filter((q) => q.taskId === activeTask.id)
                .map((q) => {
                  const freeText = questionFreeTexts[q.questionId] ?? "";
                  const submitAnswer = async (optionId?: string) => {
                    const text = freeText.trim();
                    if (!optionId && !text) return;
                    const chosenLabel = optionId
                      ? q.options.find((o) => o.id === optionId)?.label ?? optionId
                      : text;
                    setPendingTaskQuestions((prev) =>
                      prev.filter((item) => item.questionId !== q.questionId),
                    );
                    setQuestionFreeTexts((prev) => {
                      const next = { ...prev };
                      delete next[q.questionId];
                      return next;
                    });
                    updateTask(activeTask.id, (t) => ({
                      ...t,
                      chatMessages: [
                        ...t.chatMessages,
                        {
                          sender: "Kullanıcı",
                          role: "user",
                          time: nowShort(),
                          text: `${q.agentName} için yanıt: ${chosenLabel}`,
                        },
                      ],
                    }));
                    try {
                      await answerQuestion(q.questionId, optionId ? { optionId } : { text });
                    } catch (err) {
                      setError(err instanceof Error ? err.message : "Soru yanıtlanamadı.");
                    }
                  };
                  const submitCancel = async () => {
                    setPendingTaskQuestions((prev) =>
                      prev.filter((item) => item.questionId !== q.questionId),
                    );
                    await cancelQuestion(q.questionId).catch(() => undefined);
                  };
                  return (
                    <div
                      key={q.questionId}
                      className="ast-question-card"
                      style={{ margin: "0 12px 10px" }}
                      role="group"
                      aria-label={`${q.agentName} sorusu`}
                    >
                      <div className="ast-question-head">
                        <strong>{q.agentName} soruyor:</strong>
                      </div>
                      <div className="ast-question-text">{q.question}</div>
                      {q.options.length > 0 && (
                        <div className="ast-question-options">
                          {q.options.map((option) => (
                            <button
                              key={option.id}
                              type="button"
                              className="studio-btn ast-question-option"
                              title={option.description ?? option.label}
                              onClick={() => void submitAnswer(option.id)}
                            >
                              <span className="ast-question-option-label">{option.label}</span>
                              {option.description && (
                                <span className="ast-question-option-desc">{option.description}</span>
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                      {q.allowFreeText && (
                        <div className="ast-question-free">
                          <input
                            type="text"
                            value={freeText}
                            placeholder={
                              q.options.length > 0
                                ? "Ya da kendi yanıtınızı yazın…"
                                : "Yanıtınızı yazın…"
                            }
                            onChange={(e) =>
                              setQuestionFreeTexts((prev) => ({
                                ...prev,
                                [q.questionId]: e.target.value,
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                void submitAnswer();
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="studio-btn primary notif-action-btn"
                            disabled={!freeText.trim()}
                            onClick={() => void submitAnswer()}
                          >
                            Gönder
                          </button>
                        </div>
                      )}
                      <div className="notif-approval-actions">
                        <button
                          type="button"
                          className="studio-btn danger-btn notif-action-btn"
                          onClick={() => void submitCancel()}
                        >
                          İptal et
                        </button>
                      </div>
                    </div>
                  );
                })}

              {pendingPlanChoice && pendingPlanChoice.taskId === activeTask.id && (
                <div
                  className="plan-choice-card"
                  style={{
                    margin: "0 12px 10px",
                    padding: "12px 14px",
                    borderRadius: 10,
                    border: "1px solid var(--accent)",
                    background: "var(--bg-elevated)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                  }}
                >
                  <div style={{ fontWeight: 600, fontSize: 13 }}>
                    Yönetici Ajan — Bunu nasıl yapalım?
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {pendingPlanChoice.options.map((opt) => {
                      const selected = pendingPlanChoice.selectedOptionId === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            setPendingPlanChoice((prev) =>
                              prev ? { ...prev, selectedOptionId: opt.id } : null,
                            )
                          }
                          style={{
                            textAlign: "left",
                            padding: "8px 10px",
                            borderRadius: 8,
                            border: selected ? "1px solid var(--accent)" : "1px solid var(--border)",
                            background: selected ? "rgba(59, 130, 246, 0.14)" : "var(--bg-surface)",
                            color: "var(--text-primary)",
                            cursor: "pointer",
                          }}
                        >
                          <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                            {selected ? "● " : "○ "}
                            {opt.label}
                          </div>
                          <div className="muted small" style={{ marginTop: 2 }}>
                            {opt.description}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 2 }}>
                    <button
                      type="button"
                      className="studio-btn"
                      onClick={() => setPendingPlanChoice(null)}
                    >
                      İptal
                    </button>
                    <button
                      type="button"
                      className="studio-btn primary"
                      disabled={Boolean(runningTaskId)}
                      onClick={() => {
                        const chosen = pendingPlanChoice.options.find(
                          (o) => o.id === pendingPlanChoice.selectedOptionId,
                        );
                        if (!chosen) return;
                        const finalPrompt = `${chosen.directive}\n\n${pendingPlanChoice.prompt}`;
                        updateTask(activeTask.id, (t) => ({
                          ...t,
                          chatMessages: [
                            ...t.chatMessages,
                            {
                              sender: "Kullanıcı",
                              role: "user",
                              text: `Seçilen yaklaşım: ${chosen.label}`,
                              time: nowShort(),
                            },
                          ],
                        }));
                        setPendingPlanChoice(null);
                        setChatInput("");
                        void runActiveTask(finalPrompt);
                      }}
                    >
                      Seçimi Onayla ve Çalıştır
                    </button>
                  </div>
                </div>
              )}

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
                <div className="chat-composer-context">
                  <WorkspacePicker
                    compact
                    value={workspaceDir}
                    disabled={Boolean(runningTaskId)}
                    onChange={handleWorkspaceDirChange}
                  />
                  <label className="rag-toggle" title="Yanıtları seçilen klasör ve kısa belleğe göre üret">
                    <input
                      type="checkbox"
                      checked={ragEnabled}
                      disabled={Boolean(runningTaskId)}
                      onChange={(e) => setRagEnabled(e.target.checked)}
                    />
                    <span>Bu klasöre göre yanıtla</span>
                  </label>
                </div>
                <div className="chat-composer-actions">
                  <span className="composer-hint">Enter: gönder · Shift+Enter: satır</span>
                  <div className="chat-composer-buttons">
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
            <div className="context-menu-label">İkon</div>
            <div className="project-icon-picker-grid project-icon-picker-grid--menu">
              {PROJECT_ICONS.map((item) => {
                const currentIcon = resolveProjectIcon(proj.icon, proj.name, proj.workspaceDir);
                const isSelected = currentIcon === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={item.label}
                    className={isSelected ? "project-icon-option active" : "project-icon-option"}
                    style={isSelected ? { color: proj.color, borderColor: proj.color } : undefined}
                    onClick={() => void handleChangeProjectIcon(proj.id, item.id)}
                  >
                    <ProjectIconGlyph id={item.id} />
                  </button>
                );
              })}
            </div>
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
                  className="context-menu-project-btn"
                  onClick={() => assignTaskToProject(sessionMenu.taskId, p.id)}
                >
                  <ProjectIcon
                    icon={p.icon}
                    name={p.name}
                    workspaceDir={p.workspaceDir}
                    color={p.color}
                    size="sm"
                  />
                  <span>{p.name}</span>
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
                className="context-menu-project-btn"
                disabled={Boolean(runningTaskId) || Boolean(singleRunningNodeId)}
                onClick={() => {
                  setNodeMenu(null);
                  void runFeedbackFixRound(menuNode.id);
                }}
              >
                <RefreshIcon size={14} />
                <span>Bağlı Ajana Düzeltme Turu</span>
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
                  className="danger context-menu-project-btn"
                  onClick={() => deleteCanvasNode(menuNode.id)}
                >
                  <TrashIcon size={14} />
                  <span>Ajanı Sil</span>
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
              background: "var(--surface-2)",
              border: "1px solid var(--border-strong)",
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
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <ProjectIcon
                  icon={decisionsModal.project.icon}
                  name={decisionsModal.project.name}
                  workspaceDir={decisionsModal.project.workspaceDir}
                  color={decisionsModal.project.color}
                  size="lg"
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

      {!embeddedInShell && (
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
      )}

      <PromptDialog
        open={Boolean(renameProjectTarget)}
        title="Proje Adını Düzenle"
        label="Yeni proje adı"
        initialValue={renameProjectTarget?.name ?? ""}
        placeholder="Proje adı..."
        confirmLabel="Kaydet"
        onConfirm={(next) => void confirmRenameProject(next)}
        onCancel={() => setRenameProjectTarget(null)}
      />

      {!embeddedInShell && toasts.length > 0 && (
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
