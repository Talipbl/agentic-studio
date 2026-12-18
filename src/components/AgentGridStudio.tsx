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

type Props = {
  agents: Agent[];
  cliTools: CliToolStatus[];
  modelOptions: ChoiceOption[];
  workspaceDir: string;
  onWorkspaceChange: (dir: string) => void;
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

type GridEdge = {
  from: string;
  to: string;
};

const NODE_W = 212;
const NODE_H = 98;

const PALETTE_ITEMS = [
  { name: "Planlayıcı", role: "Koordinatör", color: "#3b82f6" },
  { name: "Araştırmacı", role: "Analiz / RAG", color: "#10b981" },
  { name: "Kodlayıcı", role: "Geliştirici", color: "#f59e0b" },
  { name: "Denetçi", role: "Kalite / Güvenlik", color: "#ec4899" },
  { name: "CLI / Araç", role: "Oturumlu Kanal", color: "#8b5cf6" },
];

const CONCEPT_META: Record<1 | 2 | 3, { badge: string; desc: string }> = {
  1: {
    badge: "Konsept 1 • Alt Çekmece",
    desc: "n8n & IDE hibriti: Geniş grid tuvali üstte, açılan ajan sekmeleri alttaki inceleme çekmecesinde yer alır. Düğümleri sürükleyip tıklayarak canlı takip edin.",
  },
  2: {
    badge: "Konsept 2 • Bölünmüş Panel",
    desc: "Yan yana izleme: Sol tarafta etkileşimli ajan grid tuvali, sağ tarafta ajanlar arası hızlı geçiş sağlayan çoklu sekme paneli bulunur.",
  },
  3: {
    badge: "Konsept 3 • Tarayıcı Sekmeleri",
    desc: "Odak modu: Grid tuvali sabit ilk sekme olarak durur; tıklanan her ajan tam ekran iki sütunlu inceleme sekmesi olarak açılır.",
  },
};

function nowTime(): string {
  return new Date().toLocaleTimeString("tr-TR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function createInitialGraph(readyCliLabel: string): { nodes: GridNode[]; edges: GridEdge[] } {
  return {
    nodes: [
      {
        id: "trigger",
        name: "İstek / Tetikleyici",
        role: "Oturum Girişi",
        model: "Kullanıcı Görevi",
        color: "#8b5cf6",
        x: 36,
        y: 120,
        status: "idle",
        duration: "—",
        systemPrompt: "Kullanıcıdan gelen görevi ve çalışma klasörü bağlamını Yönetici Ajana aktarır.",
        messages: [
          {
            from: "Sistem",
            to: "Tetikleyici",
            time: nowTime(),
            type: "input",
            text: "Yukarıdaki alana bir görev yazıp 'Planla' veya 'Akışı Çalıştır' düğmesine basın.",
          },
        ],
        steps: [
          {
            name: "Oturum Hazır",
            tool: "session.ready",
            duration: "0ms",
            status: "done",
            detail: "Yönetici ajana aktarıma hazır.",
          },
        ],
        jsonOutput: { status: "waiting_for_task" },
      },
      {
        id: "coordinator",
        name: "Yönetici Ajan",
        role: "Otonom Yönlendirici",
        model: "Yetenek Belleği + Router",
        color: "#3b82f6",
        x: 300,
        y: 120,
        status: "idle",
        duration: "—",
        systemPrompt:
          "Görevi analiz eder, preset yoksa en yüksek skorlu kanal/ajan/modeli seçer ve alt ajanlara devreder.",
        messages: [
          {
            from: "Yönetici Ajan",
            to: "İç Düşünce",
            time: nowTime(),
            type: "thought",
            text: `Hazır ana kanal: ${readyCliLabel}. Görev geldiğinde yetenek belleğini okuyup en uygun yürütücüyü seçeceğim.`,
          },
        ],
        steps: [
          {
            name: "Envanter Dinleme",
            tool: "orchestrator.inventory",
            duration: "—",
            status: "idle",
            detail: "CLI araçları, ajanlar ve model sağlayıcıları taranır.",
          },
        ],
        jsonOutput: { mode: "autonomous", readyChannel: readyCliLabel },
      },
    ],
    edges: [{ from: "trigger", to: "coordinator" }],
  };
}

export function AgentGridStudio({
  agents,
  cliTools,
  modelOptions,
  workspaceDir,
  onWorkspaceChange,
}: Props) {
  const readyCliTools = useMemo(() => cliTools.filter((t) => t.state === "ready"), [cliTools]);
  const readySummary = useMemo(() => {
    if (readyCliTools.length > 0) {
      const first = readyCliTools[0];
      return `${first.name}${first.models?.length ? ` (${first.models.length} model)` : ""}`;
    }
    if (modelOptions.length > 0) {
      return `${modelOptions[0].label}`;
    }
    return "Hazır kanal bekleniyor";
  }, [readyCliTools, modelOptions]);

  const [concept, setConcept] = useState<1 | 2 | 3>(1);
  const [showMemory, setShowMemory] = useState(false);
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
  const [error, setError] = useState<string | null>(null);

  const initialGraph = useMemo(() => createInitialGraph(readySummary), [readySummary]);
  const [nodes, setNodes] = useState<GridNode[]>(initialGraph.nodes);
  const [edges, setEdges] = useState<GridEdge[]>(initialGraph.edges);
  const [openTabs, setOpenTabs] = useState<string[]>(["coordinator"]);
  const [activeTab, setActiveTab] = useState<string | null>("coordinator");
  const [selectedNodeId, setSelectedNodeId] = useState<string>("coordinator");
  const [detailSubTab, setDetailSubTab] = useState<"messages" | "steps" | "json">("messages");
  const [drawerCollapsed, setDrawerCollapsed] = useState(false);

  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [scoreDraft, setScoreDraft] = useState("0.75");

  const abortRef = useRef<AbortController | null>(null);
  const dragRef = useRef<{
    nodeId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  const loadMeta = useCallback(async () => {
    const [capRes, presetRes] = await Promise.all([fetchCapabilities(), fetchPresets()]);
    setProfiles(capRes.profiles);
    setDomainLabels(capRes.domainLabels);
    setPresets(presetRes.presets);
  }, []);

  useEffect(() => {
    void loadMeta().catch(() => undefined);
  }, [loadMeta]);

  const selectNode = useCallback((id: string, openInTab = true) => {
    setSelectedNodeId(id);
    if (openInTab) {
      setOpenTabs((prev) => (prev.includes(id) ? prev : [...prev, id]));
      setActiveTab(id);
      setDrawerCollapsed(false);
    }
  }, []);

  function closeTab(e: React.MouseEvent, id: string) {
    e.stopPropagation();
    setOpenTabs((prev) => {
      const next = prev.filter((t) => t !== id);
      if (activeTab === id) {
        setActiveTab(concept === 3 ? next[next.length - 1] ?? "canvas" : next[next.length - 1] ?? null);
      }
      return next;
    });
  }

  function switchConcept(num: 1 | 2 | 3) {
    setConcept(num);
    if (num === 3 && !activeTab) {
      setActiveTab("canvas");
    } else if (num !== 3 && activeTab === "canvas") {
      setActiveTab(openTabs[0] ?? nodes[0]?.id ?? null);
    }
  }

  function buildGraphFromPlan(nextPlan: OrchestratorPlan): {
    nextNodes: GridNode[];
    nextEdges: GridEdge[];
  } {
    const t = nowTime();
    const triggerNode: GridNode = {
      id: "trigger",
      name: "İstek / Tetikleyici",
      role: "Oturum Girişi",
      model: nextPlan.presetName ?? "Otonom",
      color: "#8b5cf6",
      x: 36,
      y: 120,
      status: "done",
      duration: "0.1s",
      systemPrompt: "Kullanıcı görevini alır, çalışma klasörü ve preset bağlamıyla Yönetici Ajana devreder.",
      messages: [
        { from: "Kullanıcı", to: "Tetikleyici", time: t, type: "input", text: nextPlan.task },
        {
          from: "Tetikleyici",
          to: "Yönetici Ajan",
          time: t,
          type: "handoff",
          text: `Görev alındı (${nextPlan.domainLabel}) ve Yönetici Ajana devredildi.`,
        },
      ],
      steps: [
        {
          name: "Bağlam Enjeksiyonu",
          tool: "workspace.bind",
          duration: "12ms",
          status: "done",
          detail: workspaceDir || "Varsayılan çalışma klasörü",
        },
      ],
      jsonOutput: { planId: nextPlan.planId, domain: nextPlan.domain, workspaceDir },
    };

    const coordinatorNode: GridNode = {
      id: "coordinator",
      name: "Yönetici Ajan",
      role: "Otonom Yönlendirici",
      model: nextPlan.decidedBy === "user_override" ? "Kullanıcı Müdahalesi" : "Yetenek Router",
      color: "#3b82f6",
      x: 300,
      y: 120,
      status: "done",
      duration: "0.1s",
      systemPrompt:
        "Mevcut kanal, ajan ve model envanteri ile öğrenilmiş yetenek profillerini okuyarak en güçlü yürütücüleri seçer.",
      messages: [
        { from: "Tetikleyici", to: "Yönetici Ajan", time: t, type: "input", text: nextPlan.task },
        { from: "Yönetici Ajan", to: "İç Düşünce", time: t, type: "thought", text: nextPlan.reasoning },
        {
          from: "Yönetici Ajan",
          to: nextPlan.steps.map((s) => s.name).join(" → "),
          time: t,
          type: "handoff",
          text: nextPlan.steps
            .map((s, idx) => `[${idx + 1}] ${s.name} ⇒ ${s.targetLabel} (skor %${Math.round(s.score * 100)})`)
            .join("\n"),
        },
      ],
      steps: [
        {
          name: "Görev Alanı Sınıflandırma",
          tool: "domain.classify",
          duration: "8ms",
          status: "done",
          detail: `Alan: ${nextPlan.domainLabel}`,
        },
        {
          name: "Yetenek Belleği Skorlaması",
          tool: "capabilities.rank",
          duration: "24ms",
          status: "done",
          detail: `${nextPlan.relevantProfiles.length} geçmiş profil değerlendirildi.`,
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

    const stepColors = ["#10b981", "#f59e0b", "#ec4899", "#06b6d4"];
    const stepNodes: GridNode[] = nextPlan.steps.map((step, idx) => ({
      id: `step-${idx}`,
      stepIndex: idx,
      name: step.name,
      role: step.targetType === "cli" ? "Oturumlu CLI" : step.targetType === "agent" ? "Ajan" : "Model",
      model: step.targetLabel,
      color: stepColors[idx % stepColors.length],
      x: 580 + idx * 250,
      y: nextPlan.steps.length === 1 ? 120 : 60 + (idx % 2) * 140,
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

    const nextEdges: GridEdge[] = [{ from: "trigger", to: "coordinator" }];
    if (stepNodes.length > 0) {
      nextEdges.push({ from: "coordinator", to: stepNodes[0].id });
      for (let i = 1; i < stepNodes.length; i++) {
        nextEdges.push({ from: stepNodes[i - 1].id, to: stepNodes[i].id });
      }
    }

    return { nextNodes: [triggerNode, coordinatorNode, ...stepNodes], nextEdges };
  }

  async function handlePlanOnly() {
    if (!task.trim() || planning || running) return;
    setError(null);
    setPlanning(true);
    try {
      const res = await planTask({
        task: task.trim(),
        workspaceDir: workspaceDir.trim() || undefined,
        presetId: selectedPresetId || null,
      });
      setPlan(res.plan);
      const { nextNodes, nextEdges } = buildGraphFromPlan(res.plan);
      setNodes(nextNodes);
      setEdges(nextEdges);
      const firstStepId = nextNodes[2]?.id ?? "coordinator";
      setOpenTabs(["coordinator", ...(nextNodes[2] ? [firstStepId] : [])]);
      setActiveTab(firstStepId);
      setSelectedNodeId(firstStepId);
      setDrawerCollapsed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Plan oluşturulamadı.");
    } finally {
      setPlanning(false);
    }
  }

  function updatePlannedStep(stepIndex: number, patch: Partial<PlannedStep>) {
    setPlan((current) => {
      if (!current) return null;
      const updatedPlan: OrchestratorPlan = {
        ...current,
        decidedBy: "user_override",
        steps: current.steps.map((s, idx) => (idx === stepIndex ? { ...s, ...patch } : s)),
      };
      const updatedStep = updatedPlan.steps[stepIndex];
      setNodes((prev) =>
        prev.map((n) =>
          n.stepIndex === stepIndex
            ? {
                ...n,
                model: updatedStep.targetLabel,
                role:
                  updatedStep.targetType === "cli"
                    ? "Oturumlu CLI"
                    : updatedStep.targetType === "agent"
                      ? "Ajan"
                      : "Model",
                jsonOutput: {
                  ...n.jsonOutput,
                  targetType: updatedStep.targetType,
                  targetId: updatedStep.targetId,
                  model: updatedStep.model,
                  overriddenByUser: true,
                },
              }
            : n,
        ),
      );
      return updatedPlan;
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

  async function runLiveWorkflow(useExistingPlan = false) {
    const explicitPlan = useExistingPlan && plan && plan.task === task.trim() ? plan : undefined;
    if (!explicitPlan && !task.trim()) return;
    if (running) return;

    setError(null);
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;

    // Show coordinator pulsing while planning/starting
    setNodes((prev) =>
      prev.map((n) => (n.id === "coordinator" ? { ...n, status: "running" } : n)),
    );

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
            const { nextNodes, nextEdges } = buildGraphFromPlan(ev.plan);
            setNodes(nextNodes);
            setEdges(nextEdges);
          } else if (ev.type === "step_start") {
            const nodeId = `step-${ev.stepIndex}`;
            setSelectedNodeId(nodeId);
            setOpenTabs((prev) => (prev.includes(nodeId) ? prev : [...prev, nodeId]));
            if (concept !== 3) {
              setActiveTab(nodeId);
              setDrawerCollapsed(false);
            }
            setNodes((prev) =>
              prev.map((n) =>
                n.id === nodeId
                  ? {
                      ...n,
                      status: "running",
                      messages: [
                        ...n.messages,
                        {
                          from: n.name,
                          to: "Canlı Akış",
                          time: nowTime(),
                          type: "output",
                          text: "",
                        },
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
            );
          } else if (ev.type === "step_delta") {
            const nodeId = `step-${ev.stepIndex}`;
            setNodes((prev) =>
              prev.map((n) => {
                if (n.id !== nodeId) return n;
                const msgs = [...n.messages];
                const last = msgs[msgs.length - 1];
                if (last && last.type === "output") {
                  msgs[msgs.length - 1] = { ...last, text: last.text + ev.text };
                } else {
                  msgs.push({
                    from: n.name,
                    to: "Çıktı",
                    time: nowTime(),
                    type: "output",
                    text: ev.text,
                  });
                }
                return { ...n, messages: msgs };
              }),
            );
          } else if (ev.type === "step_done") {
            const nodeId = `step-${ev.stepIndex}`;
            const durText = `${(ev.latencyMs / 1000).toFixed(1)}s`;
            setNodes((prev) =>
              prev.map((n) => {
                if (n.id !== nodeId) return n;
                const msgs = [...n.messages];
                const last = msgs[msgs.length - 1];
                if (last && last.type === "output") {
                  msgs[msgs.length - 1] = { ...last, text: ev.output };
                }
                const steps = n.steps.map((s, i) =>
                  i === n.steps.length - 1
                    ? { ...s, name: "Görev Tamamlandı", duration: durText, status: "done" as NodeStatus }
                    : s,
                );
                return {
                  ...n,
                  status: "done",
                  duration: durText,
                  messages: msgs,
                  steps,
                  jsonOutput: {
                    ...n.jsonOutput,
                    status: "done",
                    latencyMs: ev.latencyMs,
                    outputLength: ev.output.length,
                  },
                };
              }),
            );
          } else if (ev.type === "step_error") {
            const nodeId = `step-${ev.stepIndex}`;
            const durText = `${(ev.latencyMs / 1000).toFixed(1)}s`;
            setNodes((prev) =>
              prev.map((n) =>
                n.id === nodeId
                  ? {
                      ...n,
                      status: "error",
                      duration: durText,
                      messages: [
                        ...n.messages,
                        { from: "Sistem", to: n.name, time: nowTime(), type: "output", text: `Hata: ${ev.message}` },
                      ],
                      steps: [
                        ...n.steps,
                        { name: "Yürütme Hatası", tool: "runtime.error", duration: durText, status: "error", detail: ev.message },
                      ],
                    }
                  : n,
              ),
            );
          } else if (ev.type === "evaluation_recorded") {
            const nodeId = `step-${ev.stepIndex}`;
            setNodes((prev) =>
              prev.map((n) =>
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
            );
            void loadMeta().catch(() => undefined);
          }
        },
        controller.signal,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "Akış çalıştırılamadı.");
        setNodes((prev) =>
          prev.map((n) => (n.status === "running" ? { ...n, status: "error" } : n)),
        );
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
      await loadMeta().catch(() => undefined);
    }
  }

  function addCustomCanvasAgent(item?: (typeof PALETTE_ITEMS)[number]) {
    const pick = item ?? PALETTE_ITEMS[nodes.length % PALETTE_ITEMS.length];
    const id = `custom_${Date.now().toString().slice(-4)}`;
    const newNode: GridNode = {
      id,
      name: `${pick.name} #${nodes.length}`,
      role: pick.role,
      model: readyCliTools[0]?.name ?? modelOptions[0]?.label ?? "Otomatik",
      color: pick.color,
      x: 560 + ((nodes.length * 45) % 260),
      y: 230 + ((nodes.length * 30) % 90),
      status: "idle",
      duration: "—",
      systemPrompt: `${pick.name} olarak Yönetici Ajandan gelen alt görevi yürütür.`,
      messages: [
        {
          from: "Sistem",
          to: pick.name,
          time: nowTime(),
          type: "thought",
          text: "Yeni ajan tuvale eklendi ve Yönetici Ajana bağlandı.",
        },
      ],
      steps: [
        {
          name: "Tuvale Eklendi",
          tool: "canvas.attach",
          duration: "0ms",
          status: "done",
          detail: "Yönetici Ajan ile bağlantı kuruldu.",
        },
      ],
      jsonOutput: { status: "ready", role: pick.role },
    };
    setNodes((prev) => [...prev, newNode]);
    setEdges((prev) => [...prev, { from: "coordinator", to: id }]);
    selectNode(id, true);
  }

  // Drag & drop for nodes on 10px snap grid
  function handleNodePointerDown(e: React.PointerEvent, nodeId: string) {
    if (e.button !== 0) return;
    const node = nodes.find((n) => n.id === nodeId);
    if (!node) return;
    dragRef.current = {
      nodeId,
      startX: e.clientX,
      startY: e.clientY,
      origX: node.x,
      origY: node.y,
      moved: false,
    };

    const onMove = (ev: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = ev.clientX - drag.startX;
      const dy = ev.clientY - drag.startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        drag.moved = true;
      }
      const nx = Math.max(12, Math.round((drag.origX + dx) / 10) * 10);
      const ny = Math.max(12, Math.round((drag.origY + dy) / 10) * 10);
      setNodes((prev) => prev.map((n) => (n.id === drag.nodeId ? { ...n, x: nx, y: ny } : n)));
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (dragRef.current && !dragRef.current.moved) {
        selectNode(dragRef.current.nodeId, true);
      }
      dragRef.current = null;
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  async function handleRateNode(nodeId: string, evalId: string, rating: 1 | -1) {
    try {
      await rateEvaluation(evalId, rating);
      setNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, rating } : n)));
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

  const activeNode = nodes.find((n) => n.id === activeTab) ?? null;
  const activeStep =
    activeNode?.stepIndex !== undefined && plan ? plan.steps[activeNode.stepIndex] ?? null : null;

  function renderTabsBar(includeCanvasTab: boolean) {
    return (
      <div className="tabs-bar-wrap">
        <div className="tabs-bar">
          {includeCanvasTab && (
            <button
              type="button"
              className={activeTab === "canvas" ? "agent-tab active" : "agent-tab"}
              onClick={() => setActiveTab("canvas")}
            >
              Akış Tuvali (Grid)
            </button>
          )}
          {openTabs.map((id) => {
            const node = nodes.find((n) => n.id === id);
            if (!node) return null;
            return (
              <div
                key={id}
                className={activeTab === id ? "agent-tab active" : "agent-tab"}
                onClick={() => {
                  setActiveTab(id);
                  setSelectedNodeId(id);
                  setDrawerCollapsed(false);
                }}
              >
                <span className={`status-dot ${node.status}`} />
                <span>{node.name}</span>
                <button
                  type="button"
                  className="tab-close"
                  title="Sekmeyi Kapat"
                  onClick={(e) => closeTab(e, id)}
                >
                  ×
                </button>
              </div>
            );
          })}
          {!includeCanvasTab && openTabs.length === 0 && (
            <span className="small muted" style={{ padding: "8px 12px" }}>
              Sekme açmak için griddeki bir ajana tıklayın
            </span>
          )}
        </div>
        {concept === 1 && (
          <button
            type="button"
            className="agent-tab"
            onClick={() => setDrawerCollapsed((c) => !c)}
          >
            {drawerCollapsed ? "▲ Genişlet" : "▼ Daralt"}
          </button>
        )}
      </div>
    );
  }

  function renderCanvas() {
    return (
      <div className="canvas-shell">
        <aside className="agent-palette">
          <div className="palette-heading">Ajan Paleti</div>
          {PALETTE_ITEMS.map((item) => (
            <button
              key={item.name}
              type="button"
              className="palette-btn"
              onClick={() => addCustomCanvasAgent(item)}
            >
              <span className="node-color-dot" style={{ background: item.color }} />
              <div>
                <div className="palette-btn-name">{item.name}</div>
                <div className="palette-btn-role">{item.role}</div>
              </div>
            </button>
          ))}
          <div className="palette-tip">
            İpucu: Düğümleri grid üzerinde sürükleyebilir, tıklayarak mesaj &amp; işlem sekmesini
            açabilirsiniz.
          </div>
        </aside>

        <div className="dot-grid-scroll">
          <div className="grid-canvas-inner">
            <svg className="edges-svg">
              {edges.map((edge, idx) => {
                const src = nodes.find((n) => n.id === edge.from);
                const dst = nodes.find((n) => n.id === edge.to);
                if (!src || !dst) return null;
                const x1 = src.x + NODE_W;
                const y1 = src.y + NODE_H / 2;
                const x2 = dst.x;
                const y2 = dst.y + NODE_H / 2;
                const cp = Math.max(50, Math.abs(x2 - x1) * 0.45);
                const d = `M ${x1} ${y1} C ${x1 + cp} ${y1}, ${x2 - cp} ${y2}, ${x2} ${y2}`;
                const flowing = src.status === "running" || dst.status === "running";
                const stroke = flowing ? "#3b82f6" : "rgba(148, 163, 184, 0.42)";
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

            {nodes.map((node) => {
              const isSelected = selectedNodeId === node.id;
              const isOpen = openTabs.includes(node.id);
              return (
                <div
                  key={node.id}
                  className={`node-card ${isSelected ? "selected" : ""} ${
                    node.status === "running" ? "running" : ""
                  }`}
                  style={{ left: node.x, top: node.y }}
                  onPointerDown={(e) => handleNodePointerDown(e, node.id)}
                >
                  <div className="node-head">
                    <div className="node-title-wrap">
                      <span className="node-color-dot" style={{ background: node.color }} />
                      <span className="node-name">{node.name}</span>
                    </div>
                    <span className={`status-dot ${node.status}`} title={node.status} />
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
                      {isOpen ? "Sekmede" : "Detay →"}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="canvas-floating-bar">
            <span>Grid: 20px</span>
            <span>|</span>
            <span>Sürükle &amp; Bırak Aktif</span>
          </div>
        </div>
      </div>
    );
  }

  function renderOverrideControls(stepIndex: number, step: PlannedStep) {
    const selectedCli = cliTools.find((t) => t.id === step.targetId);
    return (
      <div className="override-box">
        <div className="small muted" style={{ width: "100%" }}>
          <strong>Müdahale Et (Kanal / Ajan / Model değiştir):</strong>
        </div>
        <select
          className="studio-select"
          value={step.targetType}
          disabled={running}
          onChange={(e) => changePlannedTargetType(stepIndex, e.target.value as StepTargetType)}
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

        {step.targetType === "cli" && (
          <>
            <select
              className="studio-select"
              value={step.targetId}
              disabled={running}
              onChange={(e) => {
                const tool = cliTools.find((t) => t.id === e.target.value);
                const firstModel = tool?.models?.[0] ?? null;
                updatePlannedStep(stepIndex, {
                  targetId: e.target.value,
                  model: firstModel,
                  targetLabel: firstModel ? `${tool?.name ?? e.target.value} · ${firstModel}` : tool?.name ?? e.target.value,
                });
              }}
            >
              {readyCliTools.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            {selectedCli?.models && selectedCli.models.length > 0 && (
              <select
                className="studio-select"
                value={step.model ?? ""}
                disabled={running}
                onChange={(e) =>
                  updatePlannedStep(stepIndex, {
                    model: e.target.value,
                    targetLabel: `${selectedCli.name} · ${e.target.value}`,
                  })
                }
              >
                {selectedCli.models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            )}
          </>
        )}

        {step.targetType === "agent" && (
          <select
            className="studio-select"
            value={step.targetId}
            disabled={running}
            onChange={(e) => {
              const ag = agents.find((a) => a.id === e.target.value);
              updatePlannedStep(stepIndex, {
                targetId: e.target.value,
                targetLabel: `${ag?.name ?? e.target.value} · ${step.model ?? ""}`,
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

        {step.targetType === "model" && (
          <select
            className="studio-select"
            value={step.providerId && step.model ? `${step.providerId}|${step.model}` : ""}
            disabled={running}
            onChange={(e) => {
              const opt = modelOptions.find((o) => o.key === e.target.value);
              if (opt) {
                updatePlannedStep(stepIndex, {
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
    );
  }

  function renderInspectorBody(isWide: boolean) {
    if (!activeNode) {
      return (
        <div className="inspector-body" style={{ alignItems: "center", justifyContent: "center" }}>
          <span className="muted small">
            Grid üzerindeki herhangi bir ajana tıklayarak canlı mesaj ve işlem akışını açın.
          </span>
        </div>
      );
    }

    const messagesContent = (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {activeStep && activeNode.stepIndex !== undefined && renderOverrideControls(activeNode.stepIndex, activeStep)}
        <div className="step-row-card" style={{ flexDirection: "column", gap: 4 }}>
          <span className="small muted" style={{ fontWeight: 600 }}>
            Sistem Talimatı (System Prompt)
          </span>
          <span className="small">{activeNode.systemPrompt}</span>
        </div>
        {activeNode.messages.map((m, i) => (
          <div key={i} className={`msg-card ${m.type}`}>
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
                      ? "Gelen Mesaj"
                      : "Çıktı"}{" "}
                · {m.time}
              </span>
            </div>
            <p className="msg-text">{m.text || "…"}</p>
          </div>
        ))}
        {activeNode.evaluation && (
          <div className="row-actions">
            <span className="small muted">Yetenek belleğine geri bildirim:</span>
            <button
              type="button"
              className={activeNode.rating === 1 ? "primary small-btn" : "ghost small-btn"}
              onClick={() => void handleRateNode(activeNode.id, activeNode.evaluation!.id, 1)}
            >
              👍 İyi
            </button>
            <button
              type="button"
              className={activeNode.rating === -1 ? "primary small-btn" : "ghost small-btn"}
              onClick={() => void handleRateNode(activeNode.id, activeNode.evaluation!.id, -1)}
            >
              👎 Zayıf
            </button>
          </div>
        )}
      </div>
    );

    const stepsContent = (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {activeNode.steps.map((s, idx) => (
          <div key={idx} className="step-row-card">
            <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
              <span className="step-index-pill">{idx + 1}</span>
              <div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <strong className="small">{s.name}</strong>
                  <code className="studio-badge">{s.tool}</code>
                </div>
                <div className="small muted" style={{ marginTop: 3 }}>
                  {s.detail}
                </div>
              </div>
            </div>
            <span className="small" style={{ color: s.status === "error" ? "#f87171" : "#4ade80" }}>
              {s.duration}
            </span>
          </div>
        ))}
      </div>
    );

    const jsonContent = (
      <pre className="json-box">{JSON.stringify(activeNode.jsonOutput, null, 2)}</pre>
    );

    if (isWide) {
      return (
        <div className="inspector-body">
          <div className="step-row-card">
            <div className="node-title-wrap">
              <span className="node-color-dot" style={{ background: activeNode.color }} />
              <div>
                <strong>{activeNode.name}</strong>{" "}
                <span className="muted small">• {activeNode.role}</span>
                <div className="small muted">
                  Model/Kanal: {activeNode.model} • Süre: {activeNode.duration}
                </div>
              </div>
            </div>
            <button type="button" className="ghost" onClick={() => setActiveTab("canvas")}>
              ← Akış Tuvaline Dön
            </button>
          </div>
          <div className="fullscreen-split">
            <div>
              <div className="palette-heading" style={{ marginBottom: 8 }}>
                Ajan Mesajları &amp; Düşünce Akışı
              </div>
              {messagesContent}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div>
                <div className="palette-heading" style={{ marginBottom: 8 }}>
                  İşlem Adımları
                </div>
                {stepsContent}
              </div>
              <div>
                <div className="palette-heading" style={{ marginBottom: 8 }}>
                  Yapılandırılmış Çıktı (JSON)
                </div>
                {jsonContent}
              </div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <>
        <div className="inspector-header">
          <div className="node-title-wrap">
            <span className="node-color-dot" style={{ background: activeNode.color }} />
            <strong className="small">{activeNode.name}</strong>
            <span className="small muted">({activeNode.model})</span>
            <span className={`status-dot ${activeNode.status}`} />
          </div>
          <div className="subtab-group">
            <button
              type="button"
              className={detailSubTab === "messages" ? "subtab-btn active" : "subtab-btn"}
              onClick={() => setDetailSubTab("messages")}
            >
              Mesajlar ({activeNode.messages.length})
            </button>
            <button
              type="button"
              className={detailSubTab === "steps" ? "subtab-btn active" : "subtab-btn"}
              onClick={() => setDetailSubTab("steps")}
            >
              İşlemler ({activeNode.steps.length})
            </button>
            <button
              type="button"
              className={detailSubTab === "json" ? "subtab-btn active" : "subtab-btn"}
              onClick={() => setDetailSubTab("json")}
            >
              JSON
            </button>
          </div>
        </div>
        <div className="inspector-body">
          {detailSubTab === "messages"
            ? messagesContent
            : detailSubTab === "steps"
              ? stepsContent
              : jsonContent}
        </div>
      </>
    );
  }

  return (
    <section className="studio-root">
      <header className="studio-header">
        <div className="studio-brand">
          <div className="studio-logo">MA</div>
          <div>
            <div className="studio-brand-title">
              <span>AgentGrid Studio</span>
              <span className="studio-badge">Canlı Orkestrasyon</span>
            </div>
            <div className="studio-sub">
              Ajan durumu, görev devri ve yetenek belleği gerçek zamanlı izleme
            </div>
          </div>
        </div>

        <div className="concept-switcher" role="tablist" aria-label="Arayüz Konseptleri">
          <button
            type="button"
            className={concept === 1 ? "concept-tab active" : "concept-tab"}
            onClick={() => switchConcept(1)}
          >
            1. Alt Sekme Çekmecesi
          </button>
          <button
            type="button"
            className={concept === 2 ? "concept-tab active" : "concept-tab"}
            onClick={() => switchConcept(2)}
          >
            2. Bölünmüş Sağ Sekmeler
          </button>
          <button
            type="button"
            className={concept === 3 ? "concept-tab active" : "concept-tab"}
            onClick={() => switchConcept(3)}
          >
            3. Tam Ekran Sekmeler
          </button>
        </div>

        <div className="studio-controls">
          <button
            type="button"
            className={showMemory ? "primary" : "ghost"}
            onClick={() => {
              setShowMemory((v) => !v);
              void loadMeta().catch(() => undefined);
            }}
          >
            Yetenek Belleği ({profiles.length})
          </button>
          <button type="button" className="ghost" onClick={() => addCustomCanvasAgent()}>
            + Ajan Ekle
          </button>
          {running ? (
            <button
              type="button"
              className="ghost"
              onClick={() => abortRef.current?.abort()}
            >
              ■ Durdur
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={!task.trim() || planning}
              onClick={() => void runLiveWorkflow(true)}
            >
              ▶ Akışı Çalıştır
            </button>
          )}
        </div>
      </header>

      <form
        className="studio-taskbar"
        onSubmit={(e) => {
          e.preventDefault();
          void runLiveWorkflow(true);
        }}
      >
        <input
          className="studio-task-input"
          value={task}
          onChange={(e) => setTask(e.target.value)}
          placeholder="Yönetici ajana görev ver (örn. server/src/tools.ts dosyasını inceleyip özet çıkar)…"
          disabled={running}
        />
        <select
          className="studio-select"
          value={selectedPresetId}
          onChange={(e) => setSelectedPresetId(e.target.value)}
          disabled={running}
          title="Preset seçimi"
        >
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input
          className="studio-select"
          style={{ width: 210 }}
          value={workspaceDir}
          onChange={(e) => onWorkspaceChange(e.target.value)}
          placeholder="Çalışma klasörü"
          disabled={running}
        />
        <button
          type="button"
          className="ghost"
          disabled={!task.trim() || planning || running}
          onClick={() => void handlePlanOnly()}
        >
          {planning ? "Planlanıyor…" : "Planla"}
        </button>
      </form>

      <div className="studio-infostrip">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span className="studio-badge">{CONCEPT_META[concept].badge}</span>
          <span>{error ? `Hata: ${error}` : CONCEPT_META[concept].desc}</span>
        </div>
        <div className="studio-stats">
          <span>
            <span className="status-dot done" style={{ marginRight: 6 }} />
            {nodes.length} Ajan
          </span>
          <span>Kanal: {readySummary}</span>
        </div>
      </div>

      {showMemory ? (
        <div className="inspector-body" style={{ padding: 18 }}>
          <div className="row-actions" style={{ justifyContent: "space-between" }}>
            <strong>Yetenek &amp; Performans Belleği (Yönetici Ajanların Öğrendiği Skorlar)</strong>
            <button type="button" className="ghost" onClick={() => setShowMemory(false)}>
              Tuvale Dön
            </button>
          </div>
          {profiles.length === 0 ? (
            <p className="muted small">
              Henüz ölçüm yok. Bir görev çalıştırdığınızda ajan/model performans skorları otomatik
              kaydedilir.
            </p>
          ) : (
            profiles.map((profile) => {
              const editing = editingProfileId === profile.id;
              return (
                <div key={profile.id} className="step-row-card">
                  <div style={{ flex: 1 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <strong>{profile.label}</strong>
                      <span className="studio-badge">
                        {domainLabels[profile.domain] ?? profile.domain}
                      </span>
                      <span className="status-pill ready">
                        Skor: {Math.round(profile.score * 100)}%
                      </span>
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
                          className="studio-task-input"
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          placeholder="Yönetici gözlem notu"
                        />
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
                          İptal
                        </button>
                      </div>
                    ) : (
                      profile.managerNotes && (
                        <div className="small" style={{ marginTop: 4, color: "#c9d6ea" }}>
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
                      Düzenle
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : concept === 1 ? (
        <div className="studio-workspace">
          {renderCanvas()}
          <section className={drawerCollapsed ? "inspector-bottom collapsed" : "inspector-bottom"}>
            {renderTabsBar(false)}
            {!drawerCollapsed && renderInspectorBody(false)}
          </section>
        </div>
      ) : concept === 2 ? (
        <div className="studio-workspace split-layout">
          {renderCanvas()}
          <section className="inspector-right">
            {renderTabsBar(false)}
            {renderInspectorBody(false)}
          </section>
        </div>
      ) : (
        <div className="studio-workspace">
          {renderTabsBar(true)}
          {activeTab === "canvas" || !activeNode ? renderCanvas() : renderInspectorBody(true)}
        </div>
      )}
    </section>
  );
}
