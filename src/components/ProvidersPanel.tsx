import { useState } from "react";
import {
  createProvider,
  deleteProvider,
  type OllamaStatus,
  type Provider,
  type ProviderKind,
} from "../api";

type Props = {
  providers: Provider[];
  defaults: Record<ProviderKind, string>;
  ollama: OllamaStatus | null;
  onChanged: () => Promise<void>;
};

const KIND_LABELS: Record<ProviderKind, string> = {
  ollama: "Ollama (yerel)",
  "openai-compatible": "OpenAI uyumlu API",
};

export function ProvidersPanel({ providers, defaults, ollama, onChanged }: Props) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ProviderKind>("ollama");
  const [baseUrl, setBaseUrl] = useState(defaults.ollama ?? "");
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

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

  async function remove(id: string) {
    setError(null);
    try {
      await deleteProvider(id);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sağlayıcı silinemedi.");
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
              <button type="button" className="ghost" onClick={() => remove(provider.id)}>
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
    </section>
  );
}
