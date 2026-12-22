import { useEffect, useState } from "react";
import {
  fetchAppVersion,
  updateOrchestratorSettings,
  type AppVersionResponse,
  type ModelChoice,
  type OrchestratorSettings,
} from "../api";
import { isTauriRuntime, pickWorkspaceDir } from "../workspace";
import { MetricCard, MoonIcon, StatusBadge, SunIcon, useToast } from "./ui";
import type { AppTheme } from "../theme";

type ChoiceOption = ModelChoice & { key: string; label: string };

type SettingsAboutPanelProps = {
  theme: AppTheme;
  onChangeTheme: (theme: AppTheme) => void;
  modelOptions: ChoiceOption[];
  orchestratorSettings: OrchestratorSettings;
  workspaceDir: string;
  onWorkspaceChange: (dir: string) => void;
  onRefresh: () => Promise<void>;
  onOpenOnboarding?: () => void;
};

export function SettingsAboutPanel({
  theme,
  onChangeTheme,
  modelOptions,
  orchestratorSettings,
  workspaceDir,
  onWorkspaceChange,
  onRefresh,
  onOpenOnboarding,
}: SettingsAboutPanelProps) {
  const { pushToast } = useToast();
  const [info, setInfo] = useState<AppVersionResponse | null>(null);
  const [savingModel, setSavingModel] = useState(false);
  const [pickingDir, setPickingDir] = useState(false);
  const isDesktop = isTauriRuntime();

  const currentDefaultModelKey =
    orchestratorSettings.providerId && orchestratorSettings.model
      ? `${orchestratorSettings.providerId}|${orchestratorSettings.model}`
      : "";

  async function handleSelectDefaultModel(nextKey: string) {
    setSavingModel(true);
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
      pushToast({ title: "Varsayılan orkestrasyon modeli güncellendi", tone: "success" });
    } catch (err) {
      pushToast({
        title: "Model güncellenemedi",
        body: err instanceof Error ? err.message : String(err),
        tone: "danger",
      });
    } finally {
      setSavingModel(false);
    }
  }

  async function handlePickWorkspace() {
    if (pickingDir) return;
    setPickingDir(true);
    try {
      const picked = await pickWorkspaceDir(workspaceDir);
      if (picked) {
        onWorkspaceChange(picked);
        pushToast({ title: "Varsayılan çalışma dizini güncellendi", tone: "success" });
      }
    } catch (err) {
      pushToast({
        title: "Klasör seçilemedi",
        body: err instanceof Error ? err.message : String(err),
        tone: "danger",
      });
    } finally {
      setPickingDir(false);
    }
  }

  useEffect(() => {
    void fetchAppVersion()
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 820 }}>
      <div className="ui-card" style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <img
          src="/agentic-studio-icon.svg"
          alt="Agentic Studio"
          style={{ width: 48, height: 48, borderRadius: 12 }}
        />
        <div style={{ flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <h3 style={{ fontSize: 17, fontWeight: 650 }}>Agentic Studio</h3>
            <StatusBadge tone="info">v{info?.version ?? "1.0.0"}</StatusBadge>
            <StatusBadge tone="neutral">{isDesktop ? "Masaüstü (Tauri)" : "Web"}</StatusBadge>
          </div>
          <p className="small muted" style={{ marginTop: 4 }}>
            Yerel çok ajanlı orkestrasyon, AI Chains, RAG, Vision AI ve gözlemlenebilirlik stüdyosu.
          </p>
        </div>
      </div>

      <div className="ui-metric-grid">
        <MetricCard
          label="Uygulama Sürümü"
          value={info?.version ?? "—"}
          sub={info?.updateChannel ?? "local"}
        />
        <MetricCard label="Node.js" value={info?.nodeVersion ?? "—"} sub={info?.platform ?? "yerel"} />
        <MetricCard
          label="Python RAG Servisi"
          value={info?.pythonRagAvailable ? "Hazır" : "Yedek"}
          sub={info?.pythonRagAvailable ? "LlamaIndex + Chroma" : "SQLite FTS5"}
          tone={info?.pythonRagAvailable ? "success" : "warning"}
        />
      </div>

      <div className="ui-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h4 style={{ fontSize: 14, fontWeight: 600 }}>Görünüm &amp; Tema</h4>
          <div className="small muted" style={{ marginTop: 2 }}>
            Uygulama genelinde koyu veya açık tema arasında geçiş yapın.
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            className={theme === "dark" ? "ui-btn ui-btn--primary" : "ui-btn"}
            onClick={() => onChangeTheme("dark")}
          >
            <MoonIcon size={15} />
            <span>Koyu Tema</span>
          </button>
          <button
            type="button"
            className={theme === "light" ? "ui-btn ui-btn--primary" : "ui-btn"}
            onClick={() => onChangeTheme("light")}
          >
            <SunIcon size={15} />
            <span>Açık Tema</span>
          </button>
        </div>
      </div>

      <div className="ui-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div>
          <h4 style={{ fontSize: 14, fontWeight: 600 }}>Varsayılan Orkestrasyon &amp; Çalışma Dizini</h4>
          <div className="small muted" style={{ marginTop: 2 }}>
            Yeni görevlerde ve stüdyo oturumlarında otomatik kullanılacak yönetici modelini ve proje dizinini belirleyin.
          </div>
        </div>

        <label className="ui-field">
          <span className="ui-field-label">Varsayılan Orkestrasyon Modeli</span>
          <select
            value={currentDefaultModelKey}
            disabled={savingModel || modelOptions.length === 0}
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

        <div className="ui-field">
          <span className="ui-field-label">Varsayılan Çalışma Dizini</span>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              type="text"
              value={workspaceDir}
              onChange={(e) => onWorkspaceChange(e.target.value)}
              placeholder="Proje klasörü seçin veya yol yapıştırın..."
            />
            <button
              type="button"
              className="ui-btn ui-btn--sm"
              disabled={pickingDir}
              onClick={() => void handlePickWorkspace()}
            >
              {pickingDir ? "Seçiliyor…" : "Klasör Seç"}
            </button>
            {workspaceDir && (
              <button
                type="button"
                className="ui-btn ui-btn--ghost ui-btn--sm"
                onClick={() => onWorkspaceChange("")}
              >
                Temizle
              </button>
            )}
          </div>
        </div>
      </div>

      {onOpenOnboarding && (
        <div
          className="ui-card"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div>
            <h4 style={{ fontSize: 14, fontWeight: 600 }}>Kurulum Sihirbazı (Onboarding)</h4>
            <div className="small muted" style={{ marginTop: 2 }}>
              API sağlayıcılarını ve CLI araçlarını adım adım tekrar yapılandırın.
            </div>
          </div>
          <button type="button" className="ui-btn ui-btn--primary" onClick={onOpenOnboarding}>
            Kurulum Sihirbazını Aç
          </button>
        </div>
      )}

      <div className="ui-card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <h4 style={{ fontSize: 14, fontWeight: 600 }}>Geliştirme & Paketleme Komutları</h4>
        <div className="small muted">Masaüstü kurulum paketi oluşturmak için:</div>
        <code
          className="mono"
          style={{
            padding: "8px 10px",
            borderRadius: "var(--radius-sm)",
            background: "var(--surface-1)",
            border: "1px solid var(--border-subtle)",
            fontSize: 12,
          }}
        >
          npm run tauri:build
        </code>
      </div>
    </div>
  );
}
