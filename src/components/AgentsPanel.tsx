import { useCallback, useEffect, useMemo, useState } from "react";
import {
  approveEmployeeInboxItem,
  createAgent,
  createEmployeeInboxItem,
  deleteAgent,
  deleteEmployeeInboxItem,
  fetchEmployeeInbox,
  updateAgent,
  updateEmployeeInboxStatus,
  type Agent,
  type ModelChoice,
  type RoleInboxItem,
  type RoleInboxStatus,
  type ToolInfo,
  type ToolName,
} from "../api";
import { EnumBadge, RefreshIcon } from "./ui";

type ChoiceOption = ModelChoice & { key: string; label: string };

type Props = {
  agents: Agent[];
  availableTools: ToolInfo[];
  modelOptions: ChoiceOption[];
  onChanged: () => Promise<void>;
  initialTab?: "agents" | "inbox";
  hideInternalTabs?: boolean;
};

type AgentTemplate = {
  id: string;
  label: string;
  name: string;
  role: string;
  systemPrompt: string;
  preferredTools: ToolName[];
};

const AGENT_TEMPLATES: AgentTemplate[] = [
  {
    id: "developer",
    label: "Kod Geliştirici",
    name: "Kod Geliştirici",
    role: "Yazılım Geliştirici",
    systemPrompt:
      "Verilen teknik gereksinimleri mevcut proje mimarisine uygun, temiz ve test edilebilir kodla uygula. Gereksiz değişikliklerden kaçın ve yaptığın değişiklikleri özetle.",
    preferredTools: ["read_file", "search_dir", "write_file", "run_terminal"],
  },
  {
    id: "reviewer",
    label: "Kod İnceleyici",
    name: "Kod İnceleyici",
    role: "Güvenlik ve Kalite Denetçisi",
    systemPrompt:
      "Kod değişikliklerini hata, güvenlik açığı, kenar durumlar ve performans açısından incele. Bulguları öncelik sırasına göre ve somut çözüm önerileriyle raporla.",
    preferredTools: ["read_file", "search_dir", "search_notes"],
  },
  {
    id: "researcher",
    label: "Araştırmacı",
    name: "Araştırmacı",
    role: "Analiz ve Araştırma Uzmanı",
    systemPrompt:
      "Proje dosyalarını ve bağlamı derinlemesine analiz et. Net, kanıta dayalı mimari özetler ve uygulanabilir öneriler üret.",
    preferredTools: ["read_file", "search_dir", "search_notes", "save_note"],
  },
  {
    id: "docs",
    label: "Dokümantasyon",
    name: "Dokümantasyon Uzmanı",
    role: "Teknik Yazar",
    systemPrompt:
      "Kod tabanını inceleyerek anlaşılır, güncel ve örneklerle desteklenmiş teknik dokümantasyon ve kullanım kılavuzları hazırla.",
    preferredTools: ["read_file", "search_dir", "write_file", "save_note"],
  },
];

const AGENT_COLORS = ["#3b82f6", "#f59e0b", "#10b981", "#ec4899", "#8b5cf6", "#06b6d4"];

function colorForAgent(agentId: string, index: number): string {
  if (agentId === "builtin-yonetici") return "#3b82f6";
  if (agentId === "builtin-kodcu") return "#f59e0b";
  if (agentId === "builtin-testci") return "#10b981";
  if (agentId === "builtin-denetci") return "#ec4899";
  if (agentId === "builtin-planlayici") return "#8b5cf6";
  return AGENT_COLORS[index % AGENT_COLORS.length];
}

export function AgentsPanel({
  agents,
  availableTools,
  modelOptions,
  onChanged,
  initialTab = "agents",
  hideInternalTabs = false,
}: Props) {
  const [panelTab, setPanelTab] = useState<"agents" | "inbox">(initialTab);

  useEffect(() => {
    setPanelTab(initialTab);
  }, [initialTab]);
  const [inboxItems, setInboxItems] = useState<RoleInboxItem[]>([]);
  const [inboxLoading, setInboxLoading] = useState(false);
  const [inboxAgentFilter, setInboxAgentFilter] = useState("");
  const [inboxStatusFilter, setInboxStatusFilter] = useState<"" | RoleInboxStatus>("");
  const [newTaskAgentId, setNewTaskAgentId] = useState("");
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskDesc, setNewTaskDesc] = useState("");
  const [newTaskPriority, setNewTaskPriority] = useState<"low" | "normal" | "high">("normal");
  const [newTaskRequiresApproval, setNewTaskRequiresApproval] = useState(false);
  const [creatingTask, setCreatingTask] = useState(false);

  const [search, setSearch] = useState("");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [modelKey, setModelKey] = useState("");
  const [tools, setTools] = useState<ToolName[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Agent | null>(null);
  const [deleting, setDeleting] = useState(false);

  const availableToolNames = useMemo(
    () => new Set(availableTools.map((item) => item.name)),
    [availableTools],
  );

  const filteredAgents = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return agents;
    return agents.filter((agent) => {
      const haystack = [
        agent.name,
        agent.role,
        agent.model ?? "auto",
        agent.systemPrompt,
        ...agent.tools,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [agents, search]);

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
        setError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editorOpen, deleteTarget, saving, deleting]);

  function openCreateModal() {
    setEditingId(null);
    setName("");
    setRole("");
    setSystemPrompt("");
    setModelKey("");
    setTools([]);
    setError(null);
    setEditorOpen(true);
  }

  function openEditModal(agent: Agent) {
    setEditingId(agent.id);
    setName(agent.name);
    setRole(agent.role);
    setSystemPrompt(agent.systemPrompt);
    setModelKey(agent.providerId && agent.model ? `${agent.providerId}|${agent.model}` : "");
    setTools([...agent.tools]);
    setError(null);
    setEditorOpen(true);
  }

  function openDuplicateModal(agent: Agent) {
    setEditingId(null);
    setName(`${agent.name} (Kopya)`);
    setRole(agent.role);
    setSystemPrompt(agent.systemPrompt);
    setModelKey(agent.providerId && agent.model ? `${agent.providerId}|${agent.model}` : "");
    setTools([...agent.tools]);
    setError(null);
    setEditorOpen(true);
  }

  function applyTemplate(tpl: AgentTemplate) {
    setName(tpl.name);
    setRole(tpl.role);
    setSystemPrompt(tpl.systemPrompt);
    setTools(tpl.preferredTools.filter((tool) => availableToolNames.has(tool)));
    setError(null);
  }

  function closeEditor() {
    if (saving) return;
    setEditorOpen(false);
    setError(null);
  }

  function toggleTool(tool: ToolName) {
    setTools((current) =>
      current.includes(tool) ? current.filter((item) => item !== tool) : [...current, tool],
    );
  }

  function selectAllTools() {
    setTools(availableTools.map((t) => t.name));
  }

  function clearAllTools() {
    setTools([]);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const cleanName = name.trim();
    const cleanRole = role.trim();
    if (!cleanName || !cleanRole || saving) return;

    setError(null);
    setSaving(true);
    try {
      const selected = modelOptions.find((option) => option.key === modelKey) ?? null;
      let providerId: string | null = selected?.providerId ?? null;
      let model: string | null = selected?.model ?? null;
      if (!selected && modelKey.includes("|")) {
        const sep = modelKey.indexOf("|");
        providerId = modelKey.slice(0, sep) || null;
        model = modelKey.slice(sep + 1) || null;
      }

      const payload = {
        name: cleanName,
        role: cleanRole,
        systemPrompt: systemPrompt.trim(),
        providerId,
        model,
        tools,
      };
      if (editingId) {
        await updateAgent(editingId, payload);
        setNotice(`"${cleanName}" ajanı güncellendi.`);
      } else {
        await createAgent(payload);
        setNotice(`"${cleanName}" ajanı oluşturuldu.`);
      }
      setEditorOpen(false);
      setEditingId(null);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ajan kaydedilemedi.");
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      const removedName = deleteTarget.name;
      const removedId = deleteTarget.id;
      await deleteAgent(removedId);
      setDeleteTarget(null);
      if (editingId === removedId) {
        setEditorOpen(false);
        setEditingId(null);
      }
      setNotice(`"${removedName}" ajanı silindi.`);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ajan silinemedi.");
    } finally {
      setDeleting(false);
    }
  }

  const toolInfoByName = (toolName: ToolName) =>
    availableTools.find((item) => item.name === toolName);

  const modelLabelFor = (agent: Agent) => {
    if (!agent.model) return "Auto (Varsayılan)";
    const key = agent.providerId ? `${agent.providerId}|${agent.model}` : "";
    const match = modelOptions.find((option) => option.key === key);
    return match ? match.label : agent.model;
  };

  const hasSavedMissingModel =
    Boolean(modelKey) && !modelOptions.some((option) => option.key === modelKey);

  const refreshInbox = useCallback(async () => {
    setInboxLoading(true);
    try {
      const data = await fetchEmployeeInbox({
        agentId: inboxAgentFilter || undefined,
        status: inboxStatusFilter || undefined,
      });
      setInboxItems(data.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "İş kutusu yüklenemedi.");
    } finally {
      setInboxLoading(false);
    }
  }, [inboxAgentFilter, inboxStatusFilter]);

  useEffect(() => {
    if (panelTab !== "inbox") return;
    const timer = window.setInterval(() => {
      void refreshInbox();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [panelTab, refreshInbox]);

  useEffect(() => {
    if (!newTaskAgentId && agents.length > 0) {
      setNewTaskAgentId(agents[0].id);
    }
  }, [agents, newTaskAgentId]);

  useEffect(() => {
    void refreshInbox();
  }, [refreshInbox]);

  const openInboxCount = useMemo(
    () => inboxItems.filter((i) => i.status === "pending" || i.status === "needs_approval").length,
    [inboxItems],
  );

  async function handleCreateInboxTask(e: React.FormEvent) {
    e.preventDefault();
    if (!newTaskAgentId || !newTaskTitle.trim() || creatingTask) return;
    setCreatingTask(true);
    setError(null);
    try {
      await createEmployeeInboxItem({
        agentId: newTaskAgentId,
        title: newTaskTitle.trim(),
        description: newTaskDesc.trim(),
        priority: newTaskPriority,
        requiresApproval: newTaskRequiresApproval,
        enqueue: !newTaskRequiresApproval,
      });
      setNewTaskTitle("");
      setNewTaskDesc("");
      setNewTaskRequiresApproval(false);
      setNotice("Görev ajanın iş kutusuna eklendi.");
      await refreshInbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Görev eklenemedi.");
    } finally {
      setCreatingTask(false);
    }
  }

  async function handleInboxApprove(id: string, approved: boolean) {
    setError(null);
    try {
      await approveEmployeeInboxItem(id, approved);
      setNotice(approved ? "İstisna onaylandı ve kuyruğa alındı." : "İstisna reddedildi.");
      await refreshInbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : "İşlem başarısız.");
    }
  }

  async function handleInboxComplete(id: string) {
    setError(null);
    try {
      await updateEmployeeInboxStatus(id, "completed", "Kullanıcı tarafından tamamlandı.");
      await refreshInbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Durum güncellenemedi.");
    }
  }

  async function handleInboxDelete(id: string) {
    setError(null);
    try {
      await deleteEmployeeInboxItem(id);
      await refreshInbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Öğe silinemedi.");
    }
  }

  return (
    <section className="agents-page">
      <div className="agents-page-head">
        <div className="agents-head-info">
          <div className="agents-head-title-row">
            <h2>Ajanlar ve Palet Tanımları</h2>
            <span className="agents-count-pill">{agents.length} ajan</span>
          </div>
          <p className="muted small">
            Buradaki tüm ajanlar çalışma alanı Ajan Paletinde yer alır; sistem talimatları, varsayılan modelleri, araç yetkileri ve rol iş kutuları buradan yönetilir.
          </p>
        </div>
        <div className="agents-head-actions">
          {!hideInternalTabs && (
          <div className="ast-tabs" role="tablist" aria-label="Ajan paneli sekmeleri">
            <button
              type="button"
              role="tab"
              aria-selected={panelTab === "agents"}
              className={`ast-tab${panelTab === "agents" ? " active" : ""}`}
              onClick={() => setPanelTab("agents")}
            >
              Ajanlar ({agents.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={panelTab === "inbox"}
              className={`ast-tab${panelTab === "inbox" ? " active" : ""}`}
              onClick={() => {
                setPanelTab("inbox");
                void refreshInbox();
              }}
            >
              İş Kutusu ({openInboxCount})
            </button>
          </div>
          )}
          {panelTab === "agents" && (
            <>
              <div className="agents-search-wrap">
                <input
                  className="agents-search-input"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Ajan, rol veya araç ara..."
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
              <button type="button" className="studio-btn primary agents-create-btn" onClick={openCreateModal}>
                + Yeni Ajan
              </button>
            </>
          )}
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

      {error && !editorOpen && (
        <div className="agents-error-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="icon-btn" onClick={() => setError(null)} title="Kapat">
            ×
          </button>
        </div>
      )}

      {panelTab === "agents" && (filteredAgents.length === 0 ? (
        <div className="agents-empty-state">
          <div className="agents-empty-title">
            {agents.length === 0 ? "Henüz tanımlı ajan yok" : "Aramanızla eşleşen ajan bulunamadı"}
          </div>
          <p className="muted small">
            {agents.length === 0
              ? "İlk özel ajanınızı oluşturup Ajan Paletine ekleyin."
              : "Farklı bir arama terimi deneyin veya yeni bir ajan oluşturun."}
          </p>
          <button type="button" className="studio-btn primary" onClick={openCreateModal}>
            + Yeni Ajan Oluştur
          </button>
        </div>
      ) : (
        <div className="agents-grid">
          {filteredAgents.map((agent, idx) => {
            const accent = colorForAgent(agent.id, idx);
            const isManager = agent.id === "builtin-yonetici";
            const isBuiltin = agent.id.startsWith("builtin-");
            return (
              <article key={agent.id} className="agent-card">
                <div className="agent-card-head">
                  <div className="agent-card-identity">
                    <span className="agent-card-dot" style={{ background: accent }} />
                    <div className="agent-card-titles">
                      <div className="agent-card-name-row">
                        <strong className="agent-card-name">{agent.name}</strong>
                        {isManager && <span className="agent-badge manager">Yönetici</span>}
                        {!isManager && isBuiltin && <span className="agent-badge">Yerleşik</span>}
                      </div>
                      <span className="agent-card-role">{agent.role}</span>
                    </div>
                  </div>
                </div>

                <div className="agent-card-meta-row">
                  <span className="agent-meta-label">Model</span>
                  <span className="agent-meta-value" title={modelLabelFor(agent)}>
                    {modelLabelFor(agent)}
                  </span>
                </div>

                <div className="agent-card-prompt">
                  {agent.systemPrompt.trim() || "Sistem talimatı tanımlanmamış."}
                </div>

                <div className="agent-card-tools">
                  {agent.tools.length === 0 ? (
                    <span className="agent-tool-chip empty">Araç yetkisi yok</span>
                  ) : (
                    agent.tools.map((toolName) => {
                      const info = toolInfoByName(toolName);
                      return (
                        <span
                          key={toolName}
                          className={
                            info?.requiresApproval ? "agent-tool-chip warn" : "agent-tool-chip"
                          }
                          title={info?.description ?? toolName}
                        >
                          {info?.label ?? toolName}
                        </span>
                      );
                    })
                  )}
                </div>

                <div className="agent-card-actions">
                  <button
                    type="button"
                    className="studio-btn"
                    onClick={() => openEditModal(agent)}
                  >
                    Düzenle
                  </button>
                  <button
                    type="button"
                    className="studio-btn"
                    title="Bu ajanı şablon olarak kopyala"
                    onClick={() => openDuplicateModal(agent)}
                  >
                    Kopyala
                  </button>
                  {!isManager && (
                    <button
                      type="button"
                      className="studio-btn danger-btn agent-delete-btn"
                      onClick={() => setDeleteTarget(agent)}
                    >
                      Sil
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ))}

      {panelTab === "inbox" && (
        <div className="ast-section-stack">
          <form className="ast-form-card" onSubmit={(e) => void handleCreateInboxTask(e)}>
            <div className="wf-section-head">
              <h3>Ajan İş Kutusuna Görev Ata</h3>
              <button
                type="button"
                className="studio-btn"
                onClick={() => void refreshInbox()}
                disabled={inboxLoading}
              >
                <RefreshIcon />
                <span>Yenile</span>
              </button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 140px", gap: 10 }}>
              <select
                className="studio-select"
                value={newTaskAgentId}
                onChange={(e) => setNewTaskAgentId(e.target.value)}
                aria-label="Hedef ajan"
              >
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.role})
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="Görev başlığı (ör. Haftalık güvenlik özeti hazırla)"
              />
              <select
                className="studio-select"
                value={newTaskPriority}
                onChange={(e) => setNewTaskPriority(e.target.value as "low" | "normal" | "high")}
                aria-label="Öncelik"
              >
                <option value="low">Düşük</option>
                <option value="normal">Normal</option>
                <option value="high">Yüksek</option>
              </select>
            </div>
            <textarea
              rows={2}
              value={newTaskDesc}
              onChange={(e) => setNewTaskDesc(e.target.value)}
              placeholder="Açıklama veya teslim beklentisi (isteğe bağlı)..."
            />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={newTaskRequiresApproval}
                  onChange={(e) => setNewTaskRequiresApproval(e.target.checked)}
                />
                Çalıştırmadan önce istisna onayı iste
              </label>
              <button
                type="submit"
                className="studio-btn primary"
                disabled={creatingTask || !newTaskAgentId || !newTaskTitle.trim()}
              >
                {creatingTask ? "Ekleniyor…" : "+ İş Kutusuna Ekle"}
              </button>
            </div>
          </form>

          <div className="ast-form-card">
            <div className="wf-section-head">
              <h3>Rol İş Kutusu ({inboxItems.length})</h3>
              <div style={{ display: "flex", gap: 8 }}>
                <select
                  className="studio-select"
                  value={inboxAgentFilter}
                  onChange={(e) => setInboxAgentFilter(e.target.value)}
                  aria-label="Ajana göre filtrele"
                >
                  <option value="">Tüm ajanlar</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <select
                  className="studio-select"
                  value={inboxStatusFilter}
                  onChange={(e) => setInboxStatusFilter(e.target.value as "" | RoleInboxStatus)}
                  aria-label="Duruma göre filtrele"
                >
                  <option value="">Tüm durumlar</option>
                  <option value="needs_approval">Onay bekliyor</option>
                  <option value="pending">Bekliyor</option>
                  <option value="in_progress">Çalışıyor</option>
                  <option value="completed">Tamamlandı</option>
                  <option value="rejected">Reddedildi</option>
                  <option value="failed">Hata</option>
                </select>
              </div>
            </div>

            {inboxItems.length === 0 ? (
              <p className="muted small">Seçili filtre için iş kutusu öğesi yok.</p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {inboxItems.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      padding: "10px 12px",
                      borderRadius: 10,
                      border: "1px solid var(--border)",
                      background: "var(--bg-elevated)",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      gap: 12,
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong>{item.title}</strong>
                        <span className="agents-count-pill">{item.agentName ?? item.agentId}</span>
                        <EnumBadge value={item.status} dot />
                        <EnumBadge value={item.priority} />
                      </div>
                      {item.description && (
                        <p className="muted small" style={{ margin: "4px 0 0" }}>
                          {item.description}
                        </p>
                      )}
                      {item.output && (
                        <p className="small" style={{ margin: "6px 0 0" }}>
                          {item.output}
                        </p>
                      )}
                      {item.error && (
                        <p className="small" style={{ margin: "6px 0 0", color: "#f87171" }}>
                          {item.error}
                        </p>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                      {item.status === "needs_approval" && (
                        <>
                          <button
                            type="button"
                            className="studio-btn primary"
                            onClick={() => void handleInboxApprove(item.id, true)}
                          >
                            Onayla
                          </button>
                          <button
                            type="button"
                            className="studio-btn danger-btn"
                            onClick={() => void handleInboxApprove(item.id, false)}
                          >
                            Reddet
                          </button>
                        </>
                      )}
                      {(item.status === "pending" || item.status === "in_progress") && (
                        <button
                          type="button"
                          className="studio-btn"
                          onClick={() => void handleInboxComplete(item.id)}
                        >
                          Tamamla
                        </button>
                      )}
                      <button
                        type="button"
                        className="studio-btn danger-btn"
                        onClick={() => void handleInboxDelete(item.id)}
                      >
                        Sil
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {editorOpen && (
        <div
          className="modal-backdrop agent-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeEditor();
          }}
        >
          <form className="agent-modal-card" onSubmit={submit}>
            <div className="agent-modal-head">
              <div>
                <h3>{editingId ? "Ajanı Düzenle" : "Yeni Ajan Oluştur"}</h3>
                <p className="muted small">
                  {editingId
                    ? "Ajanın adını, rolünü, sistem talimatını, modelini ve araç yetkilerini güncelleyin."
                    : "Sıfırdan oluşturun veya aşağıdaki hazır şablonlardan biriyle hızlıca başlayın."}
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
                    {AGENT_TEMPLATES.map((tpl) => (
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
                  <span className="agent-field-label">Ajan Adı *</span>
                  <input
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Örn. Kodcu"
                    required
                  />
                </label>
                <label className="agent-field">
                  <span className="agent-field-label">Rol *</span>
                  <input
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    placeholder="Örn. Yazılım geliştirici"
                    required
                  />
                </label>
              </div>

              <label className="agent-field">
                <span className="agent-field-label">Varsayılan Model (isteğe bağlı)</span>
                <select value={modelKey} onChange={(e) => setModelKey(e.target.value)}>
                  <option value="">Auto (Otomatik / Sohbetteki seçili modeli kullan)</option>
                  {hasSavedMissingModel && (
                    <option value={modelKey}>{modelKey.split("|")[1] ?? modelKey} (Kayıtlı)</option>
                  )}
                  {modelOptions.map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="agent-field">
                <div className="agent-field-label-row">
                  <span className="agent-field-label">Sistem Talimatı</span>
                  <span className="small muted">{systemPrompt.length} karakter</span>
                </div>
                <textarea
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  placeholder="Ajanın görevleri nasıl ele alacağını, sınırlarını ve çıktı formatını yazın…"
                  rows={5}
                />
              </label>

              <div className="agent-tools-section">
                <div className="agent-field-label-row">
                  <span className="agent-field-label">
                    Araç Yetkileri ({tools.length}/{availableTools.length})
                  </span>
                  {availableTools.length > 0 && (
                    <div className="agent-tools-bulk">
                      <button
                        type="button"
                        className="copy-mini-btn"
                        onClick={selectAllTools}
                        disabled={tools.length === availableTools.length}
                      >
                        Tümünü Seç
                      </button>
                      <button
                        type="button"
                        className="copy-mini-btn"
                        onClick={clearAllTools}
                        disabled={tools.length === 0}
                      >
                        Temizle
                      </button>
                    </div>
                  )}
                </div>

                <div className="agent-tools-grid">
                  {availableTools.map((tool) => {
                    const checked = tools.includes(tool.name);
                    return (
                      <label
                        key={tool.name}
                        className={checked ? "agent-tool-option selected" : "agent-tool-option"}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleTool(tool.name)}
                        />
                        <div className="agent-tool-option-text">
                          <div className="agent-tool-option-head">
                            <strong>{tool.label}</strong>
                            {tool.requiresApproval && (
                              <span className="badge-warn">Onay gerekir</span>
                            )}
                          </div>
                          <span className="small muted">{tool.description}</span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {error && <div className="agents-error-banner">{error}</div>}
            </div>

            <div className="agent-modal-foot">
              <button type="button" className="studio-btn" onClick={closeEditor} disabled={saving}>
                İptal
              </button>
              <button
                type="submit"
                className="studio-btn primary"
                disabled={saving || !name.trim() || !role.trim()}
              >
                {saving
                  ? "Kaydediliyor…"
                  : editingId
                    ? "Değişiklikleri Kaydet"
                    : "Ajan Oluştur"}
              </button>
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
          <div className="agent-confirm-card" role="alertdialog" aria-label="Ajanı Sil">
            <h3>Ajanı Sil</h3>
            <p className="small muted">
              <strong>{deleteTarget.name}</strong> ajanını silmek istediğinize emin misiniz? Bu işlem geri alınamaz.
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
                onClick={() => void confirmDelete()}
              >
                {deleting ? "Siliniyor…" : "Ajanı Sil"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
