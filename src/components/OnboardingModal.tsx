import { useMemo, useState } from "react";
import {
  createProvider,
  syncCliToolModels,
  updateOrchestratorSettings,
  type CliToolStatus,
  type ModelChoice,
  type OllamaStatus,
  type OrchestratorSettings,
  type Provider,
  type ProviderKind,
} from "../api";
import { pickWorkspaceDir } from "../workspace";
import { MoonIcon, RefreshIcon, StatusBadge, SunIcon } from "./ui";
import type { AppTheme } from "../theme";
import "../styles/onboarding.css";

export const ONBOARDING_STORAGE_KEY = "agentic-studio:onboarding-completed:v1";

type ChoiceOption = ModelChoice & { key: string; label: string };
type SetupPath = "both" | "api" | "cli";
type StepId = "welcome" | "api" | "cli" | "finish";

type ApiPreset = {
  id: string;
  label: string;
  kind: ProviderKind;
  name: string;
  baseUrl: string;
  keyPlaceholder: string;
};

function extractCliCommands(hint: string): string[] {
  const commands: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    const cleaned = value.replace(/\s+/g, " ").trim();
    if (!cleaned || seen.has(cleaned)) return;
    seen.add(cleaned);
    commands.push(cleaned);
  };

  const quotedInstall = hint.match(/irm\s+'[^']+'\s*\|\s*iex/i);
  if (quotedInstall) {
    add(quotedInstall[0]);
  } else {
    const unquotedInstall = hint.match(/irm\s+https?:\/\/\S+\s*\|\s*iex/i);
    if (unquotedInstall) add(unquotedInstall[0]);
  }

  for (const match of hint.matchAll(/'([A-Za-z0-9][A-Za-z0-9._-]*(?:\s+[A-Za-z0-9._/-]+)*)'/g)) {
    add(match[1]);
  }

  return commands;
}

const API_PRESETS: ApiPreset[] = [
  {
    id: "openai",
    label: "OpenAI",
    kind: "openai-compatible",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    keyPlaceholder: "sk-...",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    kind: "openai-compatible",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    keyPlaceholder: "sk-or-v1-...",
  },
  {
    id: "groq",
    label: "Groq",
    kind: "openai-compatible",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    keyPlaceholder: "gsk_...",
  },
  {
    id: "ollama",
    label: "Ollama (Yerel)",
    kind: "ollama",
    name: "Ollama (Yerel)",
    baseUrl: "http://127.0.0.1:11434",
    keyPlaceholder: "",
  },
  {
    id: "custom",
    label: "Özel API",
    kind: "openai-compatible",
    name: "",
    baseUrl: "",
    keyPlaceholder: "API anahtarı (isteğe bağlı)",
  },
];

type Props = {
  open: boolean;
  theme: AppTheme;
  onChangeTheme: (theme: AppTheme) => void;
  providers: Provider[];
  ollama: OllamaStatus | null;
  cliTools: CliToolStatus[];
  modelOptions: ChoiceOption[];
  orchestratorSettings: OrchestratorSettings;
  workspaceDir: string;
  onWorkspaceChange: (dir: string) => void;
  onRefresh: () => Promise<void>;
  onComplete: () => void;
  onSkip: () => void;
};

export function OnboardingModal({
  open,
  theme,
  onChangeTheme,
  providers,
  ollama,
  cliTools,
  modelOptions,
  orchestratorSettings,
  workspaceDir,
  onWorkspaceChange,
  onRefresh,
  onComplete,
  onSkip,
}: Props) {
  const [setupPath, setSetupPath] = useState<SetupPath>("both");
  const [step, setStep] = useState<StepId>("welcome");

  // API kurulum formu
  const [presetId, setPresetId] = useState<string>("openai");
  const [kind, setKind] = useState<ProviderKind>("openai-compatible");
  const [name, setName] = useState("OpenAI");
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [savingApi, setSavingApi] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [apiSuccess, setApiSuccess] = useState<string | null>(null);

  // CLI kurulum durumu
  const [refreshing, setRefreshing] = useState(false);
  const [syncingToolId, setSyncingToolId] = useState<string | null>(null);
  const [cliMessage, setCliMessage] = useState<string | null>(null);
  const [cliError, setCliError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Özet / Varsayılan model
  const [savingDefault, setSavingDefault] = useState(false);

  const steps = useMemo<Array<{ id: StepId; label: string; sub: string }>>(() => {
    const list: Array<{ id: StepId; label: string; sub: string }> = [
      { id: "welcome", label: "Hoş Geldiniz", sub: "Kurulum yöntemini seçin" },
    ];
    if (setupPath === "both" || setupPath === "api") {
      list.push({ id: "api", label: "API Sağlayıcı", sub: "Bulut veya yerel Ollama" });
    }
    if (setupPath === "both" || setupPath === "cli") {
      list.push({ id: "cli", label: "CLI Araçları", sub: "Kodlama araçlarını doğrula" });
    }
    list.push({ id: "finish", label: "Hazır", sub: "Varsayılanlar ve özet" });
    return list;
  }, [setupPath]);

  const activeStepIndex = Math.max(
    0,
    steps.findIndex((s) => s.id === step),
  );

  const readyCliTools = useMemo(
    () => cliTools.filter((t) => t.state === "ready"),
    [cliTools],
  );
  const authRequiredCliTools = useMemo(
    () => cliTools.filter((t) => t.state === "auth_required"),
    [cliTools],
  );

  const currentDefaultModelKey =
    orchestratorSettings.providerId && orchestratorSettings.model
      ? `${orchestratorSettings.providerId}|${orchestratorSettings.model}`
      : "";

  if (!open) return null;

  function applyPreset(preset: ApiPreset) {
    setPresetId(preset.id);
    setKind(preset.kind);
    setName(preset.name);
    setBaseUrl(preset.baseUrl);
    setApiKey("");
    setApiError(null);
    setApiSuccess(null);
  }

  async function handleSaveProvider(event: React.FormEvent) {
    event.preventDefault();
    setApiError(null);
    setApiSuccess(null);
    if (!baseUrl.trim()) {
      setApiError("Base URL alanı zorunludur.");
      return;
    }
    setSavingApi(true);
    try {
      const providerName = name.trim() || (kind === "ollama" ? "Ollama (Yerel)" : "API Sağlayıcı");
      await createProvider({
        name: providerName,
        kind,
        baseUrl: baseUrl.trim(),
        apiKey: kind === "openai-compatible" && apiKey.trim() ? apiKey.trim() : undefined,
      });
      setApiKey("");
      await onRefresh();
      setApiSuccess(`"${providerName}" sağlayıcısı eklendi ve modeller yüklendi.`);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : "Sağlayıcı eklenemedi.");
    } finally {
      setSavingApi(false);
    }
  }

  async function handleRefreshStatus() {
    setRefreshing(true);
    setCliError(null);
    try {
      await onRefresh();
    } catch (err) {
      setCliError(err instanceof Error ? err.message : "Durum yenilenemedi.");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleSyncCliTool(tool: CliToolStatus) {
    setSyncingToolId(tool.id);
    setCliError(null);
    setCliMessage(null);
    try {
      const res = await syncCliToolModels(tool.id);
      await onRefresh();
      setCliMessage(`${tool.name}: ${res.allModels.length} model senkronize edildi.`);
    } catch (err) {
      setCliError(err instanceof Error ? err.message : `${tool.name} modelleri senkronize edilemedi.`);
    } finally {
      setSyncingToolId(null);
    }
  }

  async function handleCopyCommand(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // Pano erişimi yoksa sessizce geç
    }
  }

  async function handleSelectDefaultModel(nextKey: string) {
    setSavingDefault(true);
    try {
      if (!nextKey) {
        await updateOrchestratorSettings({ providerId: null, model: null });
      } else {
        const selected = modelOptions.find((o) => o.key === nextKey);
        if (selected) {
          await updateOrchestratorSettings({
            providerId: selected.providerId,
            model: selected.model,
          });
        }
      }
      await onRefresh();
    } finally {
      setSavingDefault(false);
    }
  }

  async function handlePickWorkspace() {
    const picked = await pickWorkspaceDir(workspaceDir);
    if (picked) {
      onWorkspaceChange(picked);
    }
  }

  function goNext() {
    const next = steps[activeStepIndex + 1];
    if (next) {
      setStep(next.id);
    } else {
      onComplete();
    }
  }

  function goPrev() {
    const prev = steps[activeStepIndex - 1];
    if (prev) setStep(prev.id);
  }

  const activePreset = API_PRESETS.find((p) => p.id === presetId) ?? API_PRESETS[0];

  return (
    <div className="onboarding-backdrop" role="dialog" aria-modal="true" aria-label="Agentic Studio Kurulum Sihirbazı">
      <div className="onboarding-dialog">
        <aside className="onboarding-rail">
          <div className="onboarding-rail-top">
            <div className="onboarding-brand">
              <img
                src="/agentic-studio-icon.svg"
                alt="Agentic Studio"
                className="onboarding-brand-icon"
              />
              <div>
                <div className="onboarding-brand-title">Agentic Studio</div>
                <div className="onboarding-brand-sub">v1.0.0 · Hızlı Kurulum</div>
              </div>
            </div>

            <nav className="onboarding-stepper" aria-label="Kurulum adımları">
              {steps.map((item, index) => {
                const isActive = item.id === step;
                const isDone = index < activeStepIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`onboarding-step-btn ${isActive ? "is-active" : ""} ${isDone ? "is-done" : ""}`}
                    onClick={() => setStep(item.id)}
                  >
                    <span className="onboarding-step-num">{isDone ? "✓" : index + 1}</span>
                    <span className="onboarding-step-text">
                      <span className="onboarding-step-label">{item.label}</span>
                      <span className="onboarding-step-sub">{item.sub}</span>
                    </span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="onboarding-rail-bottom">
            <div className="onboarding-readiness">
              <div className="onboarding-readiness-title">Sistem Durumu</div>
              <div className="onboarding-readiness-row">
                <span className="onboarding-readiness-left">
                  <span className={`onboarding-dot ${ollama?.reachable ? "is-ok" : ""}`} />
                  <span>Ollama</span>
                </span>
                <span className="onboarding-readiness-val">
                  {ollama?.reachable ? `${ollama.modelCount} model` : "Kapalı"}
                </span>
              </div>
              <div className="onboarding-readiness-row">
                <span className="onboarding-readiness-left">
                  <span className={`onboarding-dot ${providers.length > 0 ? "is-ok" : ""}`} />
                  <span>API Sağlayıcı</span>
                </span>
                <span className="onboarding-readiness-val">{providers.length}</span>
              </div>
              <div className="onboarding-readiness-row">
                <span className="onboarding-readiness-left">
                  <span className={`onboarding-dot ${readyCliTools.length > 0 ? "is-ok" : ""}`} />
                  <span>Hazır CLI</span>
                </span>
                <span className="onboarding-readiness-val">
                  {readyCliTools.length}/{cliTools.length}
                </span>
              </div>
              <div className="onboarding-readiness-row">
                <span className="onboarding-readiness-left">
                  <span className={`onboarding-dot ${modelOptions.length > 0 ? "is-info" : "is-warn"}`} />
                  <span>Toplam Model</span>
                </span>
                <span className="onboarding-readiness-val">{modelOptions.length}</span>
              </div>
            </div>

            <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm onboarding-skip-btn" onClick={onSkip}>
              Kurulumu şimdilik atla
            </button>
          </div>
        </aside>

        <div className="onboarding-main">
          <div className="onboarding-body" key={step}>
            {step === "welcome" && (
              <>
                <div className="onboarding-hero">
                  <span className="onboarding-eyebrow">Adım {activeStepIndex + 1} / {steps.length}</span>
                  <h2>Çalışma alanınızı hazırlayalım</h2>
                  <p>
                    Agentic Studio hem <strong>API sağlayıcıları</strong> (OpenAI, OpenRouter, Groq, yerel Ollama)
                    hem de <strong>yerel CLI kodlama araçları</strong> (Claude Code, Codex, Gemini CLI vb.) ile çalışır.
                    Nasıl başlamak istediğinizi seçin:
                  </p>
                </div>

                <div className="onboarding-path-grid">
                  <button
                    type="button"
                    className={`onboarding-path-card ${setupPath === "both" ? "is-selected" : ""}`}
                    onClick={() => setSetupPath("both")}
                  >
                    <span className="onboarding-path-icon" aria-hidden="true">
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <polygon points="12 2 2 7 12 12 22 7 12 2" />
                        <polyline points="2 12 12 17 22 12" />
                        <polyline points="2 17 12 22 22 17" />
                      </svg>
                    </span>
                    <div className="onboarding-path-content">
                      <div className="onboarding-path-head">
                        <span className="onboarding-path-title-row">
                          <span className="onboarding-path-title">API + CLI</span>
                          <StatusBadge tone="info">Önerilen</StatusBadge>
                        </span>
                      </div>
                      <div className="onboarding-path-desc">
                        Hem bulut/yerel API sağlayıcısı ekleyin hem de sisteminizdeki CLI araçlarını doğrulayıp
                        modellerini senkronize edin.
                      </div>
                    </div>
                    <span className="onboarding-path-radio" aria-hidden="true">✓</span>
                  </button>

                  <button
                    type="button"
                    className={`onboarding-path-card ${setupPath === "api" ? "is-selected" : ""}`}
                    onClick={() => setSetupPath("api")}
                  >
                    <span className="onboarding-path-icon" aria-hidden="true">
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
                      </svg>
                    </span>
                    <div className="onboarding-path-content">
                      <div className="onboarding-path-head">
                        <span className="onboarding-path-title-row">
                          <span className="onboarding-path-title">Yalnızca API</span>
                          <StatusBadge tone="neutral">Hızlı</StatusBadge>
                        </span>
                      </div>
                      <div className="onboarding-path-desc">
                        OpenAI, OpenRouter, Groq veya yerel Ollama üzerinden doğrudan API anahtarı / URL ile
                        başlayın.
                      </div>
                    </div>
                    <span className="onboarding-path-radio" aria-hidden="true">✓</span>
                  </button>

                  <button
                    type="button"
                    className={`onboarding-path-card ${setupPath === "cli" ? "is-selected" : ""}`}
                    onClick={() => setSetupPath("cli")}
                  >
                    <span className="onboarding-path-icon" aria-hidden="true">
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="4 17 10 11 4 5" />
                        <line x1="12" y1="19" x2="20" y2="19" />
                      </svg>
                    </span>
                    <div className="onboarding-path-content">
                      <div className="onboarding-path-head">
                        <span className="onboarding-path-title-row">
                          <span className="onboarding-path-title">Yalnızca CLI Araçları</span>
                          <StatusBadge tone="neutral">API anahtarsız</StatusBadge>
                        </span>
                      </div>
                      <div className="onboarding-path-desc">
                        Mevcut CLI aboneliklerinizi (Claude, Codex, Gemini, Cursor vb.) kullanın; ayrı API
                        anahtarı girmenize gerek kalmaz.
                      </div>
                    </div>
                    <span className="onboarding-path-radio" aria-hidden="true">✓</span>
                  </button>
                </div>

                <div className="onboarding-theme-section">
                  <div className="onboarding-theme-label">Görünüm Teması</div>
                  <div className="onboarding-theme-grid" role="radiogroup" aria-label="Görünüm teması">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={theme === "dark"}
                      className={`onboarding-theme-card ${theme === "dark" ? "is-selected" : ""}`}
                      onClick={() => onChangeTheme("dark")}
                    >
                      <div className="onboarding-theme-preview is-dark" aria-hidden="true">
                        <span className="onboarding-theme-preview-rail" />
                        <span className="onboarding-theme-preview-body">
                          <span className="onboarding-theme-preview-bar" />
                          <span className="onboarding-theme-preview-cards">
                            <span />
                            <span />
                          </span>
                        </span>
                      </div>
                      <div className="onboarding-theme-foot">
                        <span className="onboarding-theme-title">
                          <MoonIcon size={15} />
                          <span>Koyu Tema</span>
                        </span>
                        <span className="onboarding-path-radio" aria-hidden="true">✓</span>
                      </div>
                    </button>

                    <button
                      type="button"
                      role="radio"
                      aria-checked={theme === "light"}
                      className={`onboarding-theme-card ${theme === "light" ? "is-selected" : ""}`}
                      onClick={() => onChangeTheme("light")}
                    >
                      <div className="onboarding-theme-preview is-light" aria-hidden="true">
                        <span className="onboarding-theme-preview-rail" />
                        <span className="onboarding-theme-preview-body">
                          <span className="onboarding-theme-preview-bar" />
                          <span className="onboarding-theme-preview-cards">
                            <span />
                            <span />
                          </span>
                        </span>
                      </div>
                      <div className="onboarding-theme-foot">
                        <span className="onboarding-theme-title">
                          <SunIcon size={15} />
                          <span>Açık Tema</span>
                        </span>
                        <span className="onboarding-path-radio" aria-hidden="true">✓</span>
                      </div>
                    </button>
                  </div>
                </div>
              </>
            )}

          {step === "api" && (
            <>
              <div className="onboarding-hero">
                <span className="onboarding-eyebrow">Adım {activeStepIndex + 1} / {steps.length}</span>
                <h2>API Sağlayıcı Kurulumu</h2>
                <p>
                  Yerel Ollama veya OpenAI uyumlu bir bulut API ekleyin. API anahtarları cihazınızdaki güvenli
                  kasada saklanır.
                </p>
              </div>

              <div className="onboarding-card">
                <div className="onboarding-card-head">
                  <div>
                    <div className="onboarding-card-title">Yerel Ollama Durumu</div>
                    <div className="small muted">
                      {ollama?.reachable
                        ? `Ollama erişilebilir · ${ollama.modelCount} yerel model algılandı.`
                        : "Ollama çalışmıyor. Yerel ve ücretsiz modeller için Ollama'yı kurup başlatabilirsiniz."}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <StatusBadge tone={ollama?.reachable ? "success" : "warning"}>
                      {ollama?.reachable ? "Hazır" : "Bulunamadı"}
                    </StatusBadge>
                    {!ollama?.reachable && (
                      <a
                        className="ui-btn ui-btn--sm"
                        href="https://ollama.com/download"
                        target="_blank"
                        rel="noreferrer"
                      >
                        Ollama İndir
                      </a>
                    )}
                    <button
                      type="button"
                      className="ui-btn ui-btn--sm"
                      onClick={() => void handleRefreshStatus()}
                      disabled={refreshing}
                    >
                      <RefreshIcon size={14} />
                      <span>Yenile</span>
                    </button>
                  </div>
                </div>
              </div>

              <form className="onboarding-card" onSubmit={handleSaveProvider}>
                <div className="onboarding-card-head">
                  <div className="onboarding-card-title">Sağlayıcı Ekle</div>
                  <div className="onboarding-presets">
                    {API_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className={`onboarding-preset-chip ${presetId === preset.id ? "is-active" : ""}`}
                        onClick={() => applyPreset(preset)}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="onboarding-form-grid">
                  <label className="onboarding-field">
                    <span>Sağlayıcı Adı</span>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Örn. OpenAI"
                    />
                  </label>

                  <label className="onboarding-field">
                    <span>Tür</span>
                    <select
                      value={kind}
                      onChange={(e) => {
                        const next = e.target.value as ProviderKind;
                        setKind(next);
                        if (next === "ollama" && !baseUrl) setBaseUrl("http://127.0.0.1:11434");
                      }}
                    >
                      <option value="openai-compatible">OpenAI uyumlu API</option>
                      <option value="ollama">Ollama (Yerel)</option>
                    </select>
                  </label>

                  <label className="onboarding-field is-full">
                    <span>Base URL</span>
                    <input
                      type="url"
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder="https://api.openai.com/v1"
                      required
                    />
                  </label>

                  {kind === "openai-compatible" && (
                    <label className="onboarding-field is-full">
                      <span>API Anahtarı</span>
                      <div className="onboarding-input-row">
                        <input
                          type={showKey ? "text" : "password"}
                          value={apiKey}
                          onChange={(e) => setApiKey(e.target.value)}
                          placeholder={activePreset.keyPlaceholder || "sk-..."}
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          className="ui-btn ui-btn--sm"
                          onClick={() => setShowKey((v) => !v)}
                        >
                          {showKey ? "Gizle" : "Göster"}
                        </button>
                      </div>
                    </label>
                  )}
                </div>

                {apiError && <div className="onboarding-alert is-error">{apiError}</div>}
                {apiSuccess && <div className="onboarding-alert is-success">{apiSuccess}</div>}

                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button type="submit" className="ui-btn ui-btn--primary" disabled={savingApi}>
                    {savingApi ? "Ekleniyor…" : "Sağlayıcıyı Kaydet"}
                  </button>
                </div>
              </form>

              {providers.length > 0 && (
                <div className="onboarding-card">
                  <div className="onboarding-card-title">Ekli Sağlayıcılar ({providers.length})</div>
                  <div className="onboarding-provider-list">
                    {providers.map((p) => (
                      <div key={p.id} className="onboarding-provider-row">
                        <div>
                          <strong>{p.name}</strong>{" "}
                          <span className="muted mono" style={{ fontSize: 12 }}>
                            {p.baseUrl}
                          </span>
                        </div>
                        <StatusBadge tone="success">
                          {p.kind === "ollama" ? "Ollama" : p.hasKey ? "Anahtar kayıtlı" : "API"}
                        </StatusBadge>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {step === "cli" && (
            <>
              <div className="onboarding-hero">
                <span className="onboarding-eyebrow">Adım {activeStepIndex + 1} / {steps.length}</span>
                <h2>CLI Araçları Kurulumu</h2>
                <p>
                  Bilgisayarınızda kurulu CLI araçları otomatik taranır. Hazır olan araçların modellerini
                  senkronize edebilir, giriş gereken araçlar için oturum açma komutunu kopyalayabilirsiniz.
                </p>
              </div>

              <div className="onboarding-card-head">
                <div className="onboarding-status-strip">
                  <StatusBadge tone="success">Hazır: {readyCliTools.length}</StatusBadge>
                  <StatusBadge tone="warning">Giriş Gerekli: {authRequiredCliTools.length}</StatusBadge>
                  <StatusBadge tone="neutral">
                    Kurulu Değil: {cliTools.length - readyCliTools.length - authRequiredCliTools.length}
                  </StatusBadge>
                </div>
                <button
                  type="button"
                  className="ui-btn ui-btn--sm"
                  onClick={() => void handleRefreshStatus()}
                  disabled={refreshing}
                >
                  <RefreshIcon size={14} />
                  <span>{refreshing ? "Taranıyor…" : "Araçları Yeniden Tara"}</span>
                </button>
              </div>

              {cliError && <div className="onboarding-alert is-error">{cliError}</div>}
              {cliMessage && <div className="onboarding-alert is-success">{cliMessage}</div>}

              <div className="onboarding-cli-list">
                {cliTools.map((tool) => {
                  const tone =
                    tool.state === "ready"
                      ? "success"
                      : tool.state === "auth_required"
                        ? "warning"
                        : "neutral";
                  const stateText =
                    tool.state === "ready"
                      ? "Hazır"
                      : tool.state === "auth_required"
                        ? "Giriş gerekli"
                        : "Kurulu değil";
                  const enabledCount = (tool.allModels ?? []).filter((m) => m.enabled).length;

                  return (
                    <div key={tool.id} className="onboarding-cli-item">
                      <div className="onboarding-cli-top">
                        <div className="onboarding-cli-name">
                          <span>{tool.name}</span>
                          <StatusBadge tone={tone}>{stateText}</StatusBadge>
                          {tool.state === "ready" && enabledCount > 0 && (
                            <StatusBadge tone="info">{enabledCount} model</StatusBadge>
                          )}
                        </div>

                        {tool.state === "ready" && (
                          <button
                            type="button"
                            className="ui-btn ui-btn--sm"
                            disabled={syncingToolId === tool.id}
                            onClick={() => void handleSyncCliTool(tool)}
                          >
                            {syncingToolId === tool.id ? "Senkronize ediliyor…" : "Modelleri Senkronize Et"}
                          </button>
                        )}
                      </div>

                      <div className="small muted">{tool.detail || tool.description}</div>

                      {tool.state !== "ready" && tool.loginHint && (
                        <>
                          <div className="small muted">{tool.loginHint}</div>
                          {extractCliCommands(tool.loginHint).map((command) => {
                            const copyKey = `${tool.id}:${command}`;
                            return (
                              <div key={copyKey} className="onboarding-cli-hint">
                                <code>{command}</code>
                                <button
                                  type="button"
                                  className="ui-btn ui-btn--sm"
                                  title="Komutu kopyala"
                                  onClick={() => void handleCopyCommand(copyKey, command)}
                                >
                                  {copiedId === copyKey ? "Kopyalandı" : "Kopyala"}
                                </button>
                              </div>
                            );
                          })}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {step === "finish" && (
            <>
              <div className="onboarding-hero">
                <span className="onboarding-eyebrow">Adım {activeStepIndex + 1} / {steps.length}</span>
                <h2>Kurulum Özeti</h2>
                <p>
                  Aşağıdaki ayarları dilediğiniz zaman <strong>Ayarlar</strong> sekmesinden değiştirebilirsiniz.
                </p>
              </div>

              <div className="onboarding-summary-grid">
                <div className="onboarding-metric">
                  <span className="onboarding-metric-label">API Sağlayıcıları</span>
                  <span className="onboarding-metric-value">{providers.length}</span>
                </div>
                <div className="onboarding-metric">
                  <span className="onboarding-metric-label">Hazır CLI Araçları</span>
                  <span className="onboarding-metric-value">{readyCliTools.length}</span>
                </div>
                <div className="onboarding-metric">
                  <span className="onboarding-metric-label">Kullanılabilir Modeller</span>
                  <span className="onboarding-metric-value">{modelOptions.length}</span>
                </div>
              </div>

              {modelOptions.length === 0 && (
                <div className="onboarding-alert is-error">
                  Henüz kullanılabilir bir model algılanmadı. Devam edebilirsiniz, ancak görev çalıştırmadan
                  önce bir API sağlayıcı eklemeniz veya bir CLI aracını hazır hale getirmeniz gerekir.
                </div>
              )}

              <div className="onboarding-card">
                <label className="onboarding-field">
                  <span>Varsayılan Orkestrasyon Modeli (İsteğe Bağlı)</span>
                  <select
                    value={currentDefaultModelKey}
                    disabled={savingDefault || modelOptions.length === 0}
                    onChange={(e) => void handleSelectDefaultModel(e.target.value)}
                  >
                    <option value="">
                      {modelOptions[0]
                        ? `Otomatik (${modelOptions[0].label})`
                        : "Kullanılabilir model yok"}
                    </option>
                    {modelOptions.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="onboarding-field">
                  <span>Varsayılan Çalışma Klasörü (İsteğe Bağlı)</span>
                  <div className="onboarding-input-row">
                    <input
                      type="text"
                      value={workspaceDir}
                      onChange={(e) => onWorkspaceChange(e.target.value)}
                      placeholder="Proje klasörü seçin..."
                    />
                    <button type="button" className="ui-btn ui-btn--sm" onClick={() => void handlePickWorkspace()}>
                      Klasör Seç
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
          </div>

          <footer className="onboarding-footer">
            <div className="onboarding-progress-dots" aria-label={`Adım ${activeStepIndex + 1} / ${steps.length}`}>
              {steps.map((item, idx) => (
                <span
                  key={item.id}
                  className={`onboarding-progress-dot ${
                    idx === activeStepIndex ? "is-active" : idx < activeStepIndex ? "is-done" : ""
                  }`}
                />
              ))}
            </div>

            <div className="onboarding-footer-actions">
              {activeStepIndex > 0 && (
                <button type="button" className="ui-btn" onClick={goPrev}>
                  ← Geri
                </button>
              )}
              {step !== "finish" ? (
                <button type="button" className="ui-btn ui-btn--primary" onClick={goNext}>
                  Devam Et →
                </button>
              ) : (
                <button type="button" className="ui-btn ui-btn--primary" onClick={onComplete}>
                  Stüdyoya Başla
                </button>
              )}
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
}
