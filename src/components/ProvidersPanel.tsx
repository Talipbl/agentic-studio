import { useEffect, useState } from "react";
import {
  createProvider,
  deleteProvider,
  updateOrchestratorSettings,
  type ModelChoice,
  type OllamaStatus,
  type OrchestratorSettings,
  type Provider,
  type ProviderKind,
} from "../api";
import { ConfirmDialog, useToast } from "./ui";

type ChoiceOption = ModelChoice & { key: string; label: string };

type Props = {
  providers: Provider[];
  defaults: Record<ProviderKind, string>;
  ollama: OllamaStatus | null;
  modelOptions: ChoiceOption[];
  orchestratorSettings: OrchestratorSettings;
  onChanged: () => Promise<void>;
};

const KIND_LABELS: Record<ProviderKind, string> = {
  ollama: "Ollama (yerel)",
  "openai-compatible": "OpenAI uyumlu API",
};

export function ProvidersPanel({
  providers,
  defaults,
  ollama,
  modelOptions,
  orchestratorSettings,
  onChanged,
}: Props) {
  const { pushToast } = useToast();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ProviderKind>("ollama");
  const [baseUrl, setBaseUrl] = useState(defaults.ollama ?? "");
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [defaultModelKey, setDefaultModelKey] = useState("");
  const [savingDefault, setSavingDefault] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Provider | null>(null);

  useEffect(() => {
    if (orchestratorSettings.providerId && orchestratorSettings.model) {
      setDefaultModelKey(`${orchestratorSettings.providerId}|${orchestratorSettings.model}`);
      return;
    }
    setDefaultModelKey("");
  }, [orchestratorSettings.providerId, orchestratorSettings.model]);

  function changeKind(next: ProviderKind) {
    setKind(next);
    setBaseUrl(defaults[next] ?? "");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await createProvider({
        name: name.trim() || KIND_LABELS[kind],
        kind,
        baseUrl,
        apiKey: kind === "openai-compatible" ? apiKey : undefined,
      });
      setName("");
      setApiKey("");
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sağlayıcı eklenemedi.");
    } finally {
      setSaving(false);
    }
  }

  async function confirmRemove() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setError(null);
    try {
      await deleteProvider(target.id);
      pushToast({ title: "Sağlayıcı silindi", body: target.name, tone: "info" });
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sağlayıcı silinemedi.");
    }
  }

  async function saveDefaultModel(nextKey: string) {
    setError(null);
    setSavingDefault(true);
    setDefaultModelKey(nextKey);
    try {
      if (!nextKey) {
        await updateOrchestratorSettings({ providerId: null, model: null });
      } else {
        const selected = modelOptions.find((option) => option.key === nextKey);
        if (!selected) {
          throw new Error("Seçilen model listede yok.");
        }
        await updateOrchestratorSettings({
          providerId: selected.providerId,
          model: selected.model,
        });
      }
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Varsayılan orkestrasyon modeli kaydedilemedi.");
    } finally {
      setSavingDefault(false);
    }
  }

  return (
    <section className="panel">
      <h2>Model sağlayıcıları</h2>

      <div className={`ollama-note ${ollama?.reachable ? "ok" : "warn"}`}>
        {ollama === null && <span>Ollama durumu kontrol ediliyor…</span>}
        {ollama?.reachable && (
          <span>Ollama çalışıyor · {ollama.modelCount} model bulundu</span>
        )}
        {ollama && !ollama.reachable && (
          <span>
            Ollama bulunamadı. Yerel modeller için{" "}
            <a href="https://ollama.com/download" target="_blank" rel="noreferrer">
              Ollama’yı kurun
            </a>{" "}
            ve çalıştırın.
          </span>
        )}
      </div>

      <label>
        Varsayılan orkestrasyon modeli
        <select
          value={defaultModelKey}
          disabled={savingDefault || modelOptions.length === 0}
          onChange={(e) => void saveDefaultModel(e.target.value)}
        >
          <option value="">
            {modelOptions[0] ? `Otomatik · ilk model (${modelOptions[0].label})` : "Kullanılabilir model yok"}
          </option>
          {modelOptions.map((option) => (
            <option key={option.key} value={option.key}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <p className="muted small">
        Yeni işte Auto seçilirse bu model orkestrasyonu yapar. Kayıt yoksa listedeki ilk model kullanılır.
      </p>

      {providers.length === 0 ? (
        <p className="muted">Henüz sağlayıcı yok. Aşağıdan bir tane ekleyin.</p>
      ) : (
        <ul className="provider-list">
          {providers.map((provider) => (
            <li key={provider.id}>
              <div>
                <strong>{provider.name}</strong>
                <span className="muted"> · {KIND_LABELS[provider.kind]}</span>
                <div className="muted small">{provider.baseUrl}</div>
                {provider.kind === "openai-compatible" && (
                  <div className="small">
                    {provider.hasKey ? "Anahtar: Windows kimlik deposunda" : "Anahtar yok"}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="ui-btn ui-btn--danger ui-btn--sm"
                onClick={() => setDeleteTarget(provider)}
              >
                Sil
              </button>
            </li>
          ))}
        </ul>
      )}

      <form className="provider-form" onSubmit={submit}>
        <h3>Yeni sağlayıcı</h3>
        <label>
          Ad
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={KIND_LABELS[kind]}
          />
        </label>
        <label>
          Tür
          <select value={kind} onChange={(e) => changeKind(e.target.value as ProviderKind)}>
            <option value="ollama">{KIND_LABELS.ollama}</option>
            <option value="openai-compatible">{KIND_LABELS["openai-compatible"]}</option>
          </select>
        </label>
        <label>
          Temel adres
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        </label>
        {kind === "openai-compatible" && (
          <label>
            API anahtarı
            <input
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-…"
            />
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <button type="submit" disabled={saving || !baseUrl.trim()}>
          {saving ? "Ekleniyor…" : "Sağlayıcı ekle"}
        </button>
      </form>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Sağlayıcıyı sil"
        message={`"${deleteTarget?.name ?? ""}" sağlayıcısını kaldırmak istediğinize emin misiniz?`}
        confirmLabel="Sil"
        danger
        onConfirm={() => void confirmRemove()}
        onCancel={() => setDeleteTarget(null)}
      />
    </section>
  );
}
