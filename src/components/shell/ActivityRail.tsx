import { WORKSPACE_NAV, type AppRoute, type WorkspaceId } from "./navigation";
import { MoonIcon, SunIcon } from "../ui";
import type { AppTheme } from "../../theme";

interface ActivityRailProps {
  activeWorkspace: WorkspaceId;
  activeSubTab?: string;
  backendHealthy: boolean;
  isDesktop: boolean;
  theme: AppTheme;
  onToggleTheme: () => void;
  onSelectWorkspace: (id: WorkspaceId) => void;
  onNavigate: (route: AppRoute) => void;
  onOpenCommandPalette: () => void;
  onOpenShortcuts: () => void;
}

const WORKSPACE_SUBITEMS: Partial<
  Record<WorkspaceId, Array<{ id: string; label: string }>>
> = {
  automation: [
    { id: "workflows", label: "İş Akışları (AI Chains)" },
    { id: "assistant", label: "Kişisel Asistan" },
  ],
  team: [
    { id: "agents", label: "Ajan Kütüphanesi" },
    { id: "inbox", label: "Rol İş Kutusu" },
    { id: "memory", label: "Yetenek & Performans" },
  ],
  knowledge: [
    { id: "rag", label: "Klasör İndeksleri & Arama" },
    { id: "decisions", label: "Kısa Bellek & Proje Kararları" },
  ],
  ops: [
    { id: "overview", label: "Canlı Özet & Kurtarma" },
    { id: "traces", label: "Çalıştırmalar & OTel İzleri" },
    { id: "audit", label: "Komut Denetim Günlüğü" },
  ],
  settings: [
    { id: "providers", label: "Sağlayıcılar & Modeller" },
    { id: "cli-tools", label: "CLI Araçları" },
    { id: "compare", label: "Karşılaştırma Labı" },
    { id: "security", label: "Güvenlik & Sandbox" },
    { id: "hooks", label: "Komut Hook'ları" },
    { id: "about", label: "Hakkında" },
  ],
};

function WorkspaceIcon({ id }: { id: WorkspaceId }) {
  switch (id) {
    case "studio":
      return (
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="8.5" y="14" width="7" height="7" rx="1.5" />
          <path d="M10 6.5h4M12 10v4" />
        </svg>
      );
    case "automation":
      return (
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
        </svg>
      );
    case "team":
      return (
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="9" cy="8" r="3.2" />
          <path d="M3 19a6 6 0 0 1 12 0" />
          <circle cx="17.5" cy="9.5" r="2.5" />
          <path d="M15.5 19a4.5 4.5 0 0 1 5.5-4.3" />
        </svg>
      );
    case "knowledge":
      return (
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
          <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
          <path d="M8 7h8M8 11h6" />
        </svg>
      );
    case "ops":
      return (
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
        </svg>
      );
    case "settings":
      return (
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      );
  }
}

export function ActivityRail({
  activeWorkspace,
  activeSubTab,
  backendHealthy,
  isDesktop,
  theme,
  onToggleTheme,
  onSelectWorkspace,
  onNavigate,
  onOpenCommandPalette,
  onOpenShortcuts,
}: ActivityRailProps) {
  return (
    <aside className="activity-rail" aria-label="Ana Çalışma Alanları">
      <div className="rail-group">
        <div className="rail-item-wrap">
          <button
            type="button"
            className="rail-brand"
            aria-label="Agentic Studio"
            onClick={() => onSelectWorkspace("studio")}
          >
            <img src="/agentic-studio-icon.svg" alt="Agentic Studio" />
          </button>
          <div className="rail-flyout rail-flyout--pill">
            <span className="rail-flyout-title">Agentic Studio</span>
          </div>
        </div>

        {WORKSPACE_NAV.map((item) => {
          const active = activeWorkspace === item.id;
          const subItems = WORKSPACE_SUBITEMS[item.id];
          return (
            <div key={item.id} className="rail-item-wrap">
              <button
                type="button"
                className={`rail-item ${active ? "active" : ""}`}
                aria-label={item.label}
                aria-current={active ? "page" : undefined}
                onClick={() => onSelectWorkspace(item.id)}
              >
                <WorkspaceIcon id={item.id} />
              </button>

              <div className={`rail-flyout ${subItems ? "rail-flyout--menu" : "rail-flyout--pill"}`}>
                <div className="rail-flyout-head">
                  <span className="rail-flyout-title">{item.label}</span>
                  <span className="cmd-kbd">{item.shortcut}</span>
                </div>
                {subItems ? (
                  <div className="rail-flyout-list">
                    {subItems.map((sub) => {
                      const subActive = active && activeSubTab === sub.id;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          className={`rail-flyout-btn ${subActive ? "active" : ""}`}
                          onClick={() => onNavigate({ workspace: item.id, subTab: sub.id })}
                        >
                          {sub.label}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rail-flyout-desc">{item.description}</div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="rail-group">
        <div className="rail-divider" />

        <div className="rail-item-wrap rail-item-wrap--bottom">
          <button
            type="button"
            className="rail-item"
            aria-label={theme === "dark" ? "Açık Temaya Geç" : "Koyu Temaya Geç"}
            onClick={onToggleTheme}
          >
            {theme === "dark" ? <SunIcon size={21} /> : <MoonIcon size={21} />}
          </button>
          <div className="rail-flyout rail-flyout--pill">
            <span className="rail-flyout-title">
              {theme === "dark" ? "Açık Temaya Geç" : "Koyu Temaya Geç"}
            </span>
          </div>
        </div>

        <div className="rail-item-wrap rail-item-wrap--bottom">
          <button
            type="button"
            className="rail-item"
            aria-label="Komut Paleti"
            onClick={onOpenCommandPalette}
          >
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="7" />
              <line x1="20" y1="20" x2="16.65" y2="16.65" />
            </svg>
          </button>
          <div className="rail-flyout rail-flyout--pill">
            <div className="rail-flyout-head">
              <span className="rail-flyout-title">Komut Paleti</span>
              <span className="cmd-kbd">Ctrl+K</span>
            </div>
          </div>
        </div>

        <div className="rail-item-wrap rail-item-wrap--bottom">
          <button
            type="button"
            className="rail-item"
            aria-label="Klavye Kısayolları"
            onClick={onOpenShortcuts}
          >
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
          </button>
          <div className="rail-flyout rail-flyout--pill">
            <div className="rail-flyout-head">
              <span className="rail-flyout-title">Klavye Kısayolları</span>
              <span className="cmd-kbd">Ctrl+?</span>
            </div>
          </div>
        </div>

        <div className="rail-item-wrap rail-item-wrap--bottom">
          <div className="rail-health" aria-label={backendHealthy ? "Motor Hazır" : "Bağlanıyor"}>
            <span className={`rail-health-dot ${backendHealthy ? "ok" : "bad"}`} />
          </div>
          <div className="rail-flyout rail-flyout--pill">
            <span className="rail-flyout-title">
              {backendHealthy ? "Motor Hazır" : "Bağlanıyor..."} · {isDesktop ? "Masaüstü" : "Web"}
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
}
