import { useState } from "react";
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

export function AgentsPanel({ agents, availableTools, modelOptions, onChanged }: Props) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [modelKey, setModelKey] = useState("");
  const [tools, setTools] = useState<ToolName[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function resetForm() {
    setEditingId(null);
    setName("");
    setRole("");
    setSystemPrompt("");
    setModelKey("");
    setTools([]);
    setError(null);
  }

  function startEdit(agent: Agent) {
    setEditingId(agent.id);
    setName(agent.name);
    setRole(agent.role);
    setSystemPrompt(agent.systemPrompt);
    setModelKey(agent.providerId && agent.model ? `${agent.providerId}|${agent.model}` : "");
    setTools(agent.tools);
    setError(null);
  }

  function toggleTool(tool: ToolName) {
    setTools((current) =>
      current.includes(tool) ? current.filter((item) => item !== tool) : [...current, tool],
    );
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const selected = modelOptions.find((option) => option.key === modelKey) ?? null;
      const payload = {
        name: name.trim(),
        role: role.trim(),
        systemPrompt: systemPrompt.trim(),
        providerId: selected?.providerId ?? null,
        model: selected?.model ?? null,
        tools,
      };
      if (editingId) {
        await updateAgent(editingId, payload);
      } else {
        await createAgent(payload);
      }
      resetForm();
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ajan kaydedilemedi.");
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string) {
    setError(null);
    try {
      await deleteAgent(id);
      if (editingId === id) {
        resetForm();
      }
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ajan silinemedi.");
    }
  }

  const toolLabel = (name: ToolName) =>
    availableTools.find((item) => item.name === name)?.label ?? name;

  return (
    <section className="panel">
      <h2>Ajanlar ve Palet Tanımları</h2>
      <p className="muted small" style={{ marginTop: -4, marginBottom: 12 }}>
        Buradaki tüm ajanlar (Yönetici Ajan dahil) çalışma alanı Ajan Paletinde yer alır; kuralları ve varsayılan modelleri doğrudan buradan yönetilir.
      </p>

      {agents.length === 0 ? (
        <p className="muted">Henüz ajan yok. Aşağıdan yeni bir ajan oluşturun.</p>
      ) : (
        <ul className="provider-list">
          {agents.map((agent) => (
            <li key={agent.id}>
              <div>
                <strong>{agent.name}</strong>
                {agent.id === "builtin-yonetici" && (
                  <span className="badge-muted" style={{ marginLeft: 6 }}>Yönetici</span>
                )}
                <span className="muted"> · {agent.role}</span>
                <div className="muted small">Model: {agent.model ?? "Auto"}</div>
                <div className="small muted">
                  Araçlar:{" "}
                  {agent.tools.length > 0 ? agent.tools.map(toolLabel).join(", ") : "Yok"}
                </div>
              </div>
              <div className="row-actions">
                <button type="button" className="ghost" onClick={() => startEdit(agent)}>
                  Düzenle
                </button>
                {agent.id !== "builtin-yonetici" && (
                  <button type="button" className="ghost" onClick={() => remove(agent.id)}>
                    Sil
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <form className="provider-form" onSubmit={submit}>
        <h3>{editingId ? "Ajanı düzenle" : "Yeni ajan"}</h3>
        <label>
          Ad
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Örn. Kodcu"
            required
          />
        </label>
        <label>
          Rol
          <input
            value={role}
            onChange={(e) => setRole(e.target.value)}
            placeholder="Örn. Yazılım geliştirici"
            required
          />
        </label>
        <label>
          Sistem talimatı
          <textarea
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
            placeholder="Ajanın nasıl davranacağını yazın…"
            rows={4}
          />
        </label>
        <label>
          Varsayılan model (isteğe bağlı)
          <select value={modelKey} onChange={(e) => setModelKey(e.target.value)}>
            <option value="">Auto (Otomatik / Sohbetteki seçili modeli kullan)</option>
            {modelOptions.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="tool-fieldset">
          <legend>Araçlar</legend>
          {availableTools.map((tool) => (
            <label key={tool.name} className="checkbox-row">
              <input
                type="checkbox"
                checked={tools.includes(tool.name)}
                onChange={() => toggleTool(tool.name)}
              />
              <span>
                <strong>{tool.label}</strong>
                {tool.requiresApproval && <span className="badge-warn">Onay gerekir</span>}
                <small className="muted"> — {tool.description}</small>
              </span>
            </label>
          ))}
        </fieldset>
        {error && <p className="error">{error}</p>}
        <div className="row-actions">
          <button type="submit" disabled={saving || !name.trim() || !role.trim()}>
            {saving ? "Kaydediliyor…" : editingId ? "Güncelle" : "Ajan oluştur"}
          </button>
          {editingId && (
            <button type="button" className="ghost" onClick={resetForm}>
              İptal
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
