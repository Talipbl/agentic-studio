import { useEffect, useRef, useState } from "react";
import type { CliToolStatus, ModelChoice, OrchestratorPreset, OrchestratorSettings } from "../../api";
import { StatusBadge } from "../ui";

type ChoiceOption = ModelChoice & { key: string; label: string };

interface OrchestrationConfigPopoverProps {
  presets: OrchestratorPreset[];
  activePresetId: string;
  modelOptions: ChoiceOption[];
  orchestratorSettings: OrchestratorSettings;
  currentModelKey: string;
  cliTools: CliToolStatus[];
  disabled?: boolean;
  autoLabel: string;
  onSelectPreset: (presetId: string) => void;
  onSelectModel: (modelKey: string) => void;
}

export function OrchestrationConfigPopover({
  presets,
  activePresetId,
  modelOptions,
  currentModelKey,
  cliTools,
  disabled = false,
  autoLabel,
  onSelectPreset,
  onSelectModel,
}: OrchestrationConfigPopoverProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const activePreset = presets.find((p) => p.id === activePresetId) ?? null;
  const presetAllowsCli = !activePreset || activePreset.allowedChannels.includes("cli");
  const filteredOptions = presetAllowsCli
    ? modelOptions
    : modelOptions.filter((o) => !o.providerId.startsWith("cli:"));

  const effectiveModelKey =
    currentModelKey === "auto" || filteredOptions.some((o) => o.key === currentModelKey)
      ? currentModelKey
      : "auto";

  const presetCliTool = activePreset?.preferredCliToolId
    ? cliTools.find((t) => t.id === activePreset.preferredCliToolId)
    : undefined;

  const presetCliWarning =
    activePreset?.preferredChannel === "cli" &&
    activePreset.preferredCliToolId &&
    presetCliTool?.state !== "ready"
      ? `${presetCliTool?.name ?? activePreset.preferredCliToolId} hazır değil (${
          presetCliTool?.state === "auth_required"
            ? "oturum açılmamış"
            : presetCliTool
              ? "kurulu değil"
              : "tanımlı değil"
        }); tercih uygulanmıyor.`
      : null;

  const activeModelLabel =
    effectiveModelKey === "auto"
      ? "Auto"
      : (filteredOptions.find((o) => o.key === effectiveModelKey)?.model ?? effectiveModelKey);

  return (
    <div ref={wrapRef} style={{ position: "relative" }}>
      <button
        type="button"
        className={`studio-btn ${open ? "active" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title={presetCliWarning ?? "Yönlendirme preset'i ve yönetici modelini yapılandır"}
        style={{ maxWidth: 260 }}
      >
        {presetCliWarning && (
          <span style={{ color: "var(--status-warning)" }} aria-label="Uyarı">
            ⚠
          </span>
        )}
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {activePreset?.name ?? "Auto"} · {activeModelLabel}
        </span>
        <span className="muted" style={{ fontSize: 10 }}>
          ▾
        </span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Orkestrasyon Ayarları"
          style={{
            position: "absolute",
            top: "calc(100% + 6px)",
            right: 0,
            width: 340,
            zIndex: 60,
            background: "var(--surface-2)",
            border: "1px solid var(--border-strong)",
            borderRadius: "var(--radius-md)",
            boxShadow: "var(--shadow-lg)",
            padding: 14,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <strong style={{ fontSize: 13 }}>Orkestrasyon Ayarları</strong>
            <StatusBadge tone={presetAllowsCli ? "info" : "neutral"}>
              {presetAllowsCli ? "API + CLI" : "Yalnızca API"}
            </StatusBadge>
          </div>

          <label className="ui-field">
            <span className="ui-field-label">Yönlendirme Preset'i</span>
            <select
              className="studio-select"
              value={activePresetId}
              disabled={disabled}
              onChange={(e) => onSelectPreset(e.target.value)}
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>

          {presetCliWarning && (
            <div
              style={{
                padding: "8px 10px",
                borderRadius: "var(--radius-sm)",
                background: "var(--status-warning-bg)",
                border: "1px solid var(--status-warning-border)",
                color: "#f6ce7a",
                fontSize: 12,
              }}
            >
              ⚠ {presetCliWarning}
            </div>
          )}

          <label className="ui-field">
            <span className="ui-field-label">Yönetici Modeli</span>
            <select
              className="studio-select"
              value={effectiveModelKey}
              disabled={disabled}
              onChange={(e) => onSelectModel(e.target.value)}
            >
              <option value="auto">Auto · {autoLabel}</option>
              {filteredOptions.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </div>
  );
}
