import { useEffect, useMemo, useState } from "react";
import {
  createAgent,
  deleteAgent,
  updateAgent,
  type Agent,
  type ModelChoice,
  type ToolInfo,
  type ToolName,
} from "../api";

type ChoiceOption = ModelChoice & { key: string; label: string };

type Props = {
  agents: Agent[];
  availableTools: ToolInfo[];
  modelOptions: ChoiceOption[];
  onChanged: () => Promise<void>;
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

export function AgentsPanel({ agents, availableTools, modelOptions, onChanged }: Props) {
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

  return (
    <section className="agents-page">
      <div className="agents-page-head">
        <div className="agents-head-info">
          <div className="agents-head-title-row">
            <h2>Ajanlar ve Palet Tanımları</h2>
            <span className="agents-count-pill">{agents.length} ajan</span>
          </div>
          <p className="muted small">
            Buradaki tüm ajanlar çalışma alanı Ajan Paletinde yer alır; sistem talimatları, varsayılan modelleri ve araç yetkileri buradan yönetilir.
          </p>
        </div>
        <div className="agents-head-actions">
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

      {filteredAgents.length === 0 ? (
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
