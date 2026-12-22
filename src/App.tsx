import { useCallback, useEffect, useState } from "react";
import {
  fetchAgents,
  fetchCapabilities,
  fetchCliTools,
  fetchHealth,
  fetchModels,
  fetchOllamaStatus,
  fetchOrchestratorSettings,
  fetchProviders,
  fetchTools,
  type Agent,
  type CapabilityProfile,
  type CliToolStatus,
  type HealthResponse,
  type ModelChoice,
  type OllamaStatus,
  type OrchestratorSettings,
  type Provider,
  type ProviderKind,
  type TaskDomain,
  type ToolInfo,
} from "./api";
import { AgentGridStudio, type SecondaryView } from "./components/AgentGridStudio";
import { AgentsPanel } from "./components/AgentsPanel";
import { AssistantPanel } from "./components/AssistantPanel";
import { CliToolsPanel } from "./components/CliToolsPanel";
import { ComparePanel } from "./components/ComparePanel";
import { HooksPanel } from "./components/HooksPanel";
import { KnowledgeDecisionsPanel } from "./components/KnowledgeDecisionsPanel";
import { MemoryPanel } from "./components/MemoryPanel";
import { ONBOARDING_STORAGE_KEY, OnboardingModal } from "./components/OnboardingModal";
import { OpsPanel } from "./components/OpsPanel";
import { ProvidersPanel } from "./components/ProvidersPanel";
import { RagPanel } from "./components/RagPanel";
import { SecurityPanel } from "./components/SecurityPanel";
import { SettingsAboutPanel } from "./components/SettingsAboutPanel";
import { WorkflowsPanel } from "./components/WorkflowsPanel";
import {
  ActionCenter,
  ActivityRail,
  CommandPalette,
  routeFromLegacyView,
  ShortcutsModal,
  WORKSPACE_NAV,
  WorkspaceChip,
  type AppRoute,
  type AutomationTab,
  type KnowledgeTab,
  type OpsTab,
  type SettingsTab,
  type TeamTab,
  type WorkspaceId,
} from "./components/shell";
import { SubTabs } from "./components/ui";
import { isTauriRuntime } from "./workspace";
import { applyTheme, getStoredTheme, type AppTheme } from "./theme";
import "./styles/shell.css";
import "./App.css";

type ChoiceOption = ModelChoice & { key: string; label: string };

const DEFAULT_SUBTAB: Record<Exclude<WorkspaceId, "studio">, string> = {
  automation: "workflows",
  team: "agents",
  knowledge: "rag",
  ops: "overview",
  settings: "providers",
};

const SUBTAB_LABELS: Record<string, string> = {
  workflows: "İş Akışları",
  assistant: "Kişisel Asistan",
  agents: "Ajan Kütüphanesi",
  inbox: "Rol İş Kutusu",
  memory: "Yetenek & Performans",
  rag: "Klasör İndeksleri & Arama",
  decisions: "Kısa Bellek & Proje Kararları",
  overview: "Canlı Özet & Kurtarma",
  traces: "Çalıştırmalar & OTel İzleri",
  audit: "Komut Denetim Günlüğü",
  providers: "Sağlayıcılar & Modeller",
  "cli-tools": "CLI Araçları",
  compare: "Karşılaştırma Labı",
  security: "Güvenlik & Sandbox",
  hooks: "Komut Hook'ları",
  about: "Hakkında",
};

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [defaults, setDefaults] = useState<Record<ProviderKind, string>>({
    ollama: "http://127.0.0.1:11434",
    "openai-compatible": "https://api.openai.com/v1",
  });
  const [ollama, setOllama] = useState<OllamaStatus | null>(null);
  const [options, setOptions] = useState<ChoiceOption[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [availableTools, setAvailableTools] = useState<ToolInfo[]>([]);
  const [cliTools, setCliTools] = useState<CliToolStatus[]>([]);
  const [workspaceDir, setWorkspaceDir] = useState("");
  const [orchestratorSettings, setOrchestratorSettings] = useState<OrchestratorSettings>({
    providerId: null,
    model: null,
  });
  const [capabilityProfiles, setCapabilityProfiles] = useState<CapabilityProfile[]>([]);
  const [domainLabels, setDomainLabels] = useState<Record<TaskDomain, string>>(
    {} as Record<TaskDomain, string>,
  );

  // Yeni 6-çalışma alanlı rota durumu
  const [route, setRoute] = useState<AppRoute>({ workspace: "studio" });
  const [theme, setTheme] = useState<AppTheme>(() => getStoredTheme());

  const handleChangeTheme = useCallback((next: AppTheme) => {
    setTheme(next);
    applyTheme(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: AppTheme = prev === "dark" ? "light" : "dark";
      applyTheme(next);
      return next;
    });
  }, []);
  const [commandOpen, setCommandOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(ONBOARDING_STORAGE_KEY) !== "1";
    } catch {
      return false;
    }
  });

  const closeOnboarding = useCallback(() => {
    try {
      localStorage.setItem(ONBOARDING_STORAGE_KEY, "1");
    } catch {
      // ignore storage errors
    }
    setOnboardingOpen(false);
  }, []);
  const [externalPromptRequest, setExternalPromptRequest] = useState<{
    id: number;
    prompt: string;
  } | null>(null);
  const [externalCliModelKey, setExternalCliModelKey] = useState<{
    id: number;
    key: string;
  } | null>(null);

  const isDesktop = isTauriRuntime();

  const navigate = useCallback((next: AppRoute) => {
    if (next.workspace === "studio") {
      setRoute({ workspace: "studio" });
      return;
    }
    setRoute({
      workspace: next.workspace,
      subTab: next.subTab ?? DEFAULT_SUBTAB[next.workspace],
    });
  }, []);

  const selectWorkspace = useCallback(
    (workspace: WorkspaceId) => {
      if (workspace === "studio") {
        setRoute({ workspace: "studio" });
      } else {
        setRoute((prev) =>
          prev.workspace === workspace
            ? prev
            : { workspace, subTab: DEFAULT_SUBTAB[workspace] },
        );
      }
    },
    [],
  );

  const handleLegacySecondaryView = useCallback(
    (view: SecondaryView) => {
      navigate(routeFromLegacyView(view));
    },
    [navigate],
  );

  const loadCapabilities = useCallback(async () => {
    const capRes = await fetchCapabilities().catch(() => null);
    if (capRes) {
      setCapabilityProfiles(capRes.profiles);
      setDomainLabels(capRes.domainLabels);
    }
  }, []);

  const loadWorkspaceMeta = useCallback(async () => {
    const [provRes, ollamaRes, agentRes, toolsRes, cliRes, orchRes] = await Promise.all([
      fetchProviders(),
      fetchOllamaStatus(),
      fetchAgents(),
      fetchTools(),
      fetchCliTools(),
      fetchOrchestratorSettings(),
    ]);
    setProviders(provRes.providers);
    setDefaults(provRes.defaults);
    setOllama(ollamaRes);
    setAgents(agentRes.agents);
    setAvailableTools(toolsRes.tools);
    setCliTools(cliRes.tools);
    setOrchestratorSettings(orchRes);

    const groups = await Promise.all(
      provRes.providers.map(async (provider) => {
        try {
          const { models } = await fetchModels(provider.id);
          return models.map<ChoiceOption>((model) => ({
            providerId: provider.id,
            model,
            key: `${provider.id}|${model}`,
            label: `${model} · ${provider.name}`,
          }));
        } catch {
          return [];
        }
      }),
    );

    const cliModelOptions = cliRes.tools
      .filter((tool) => tool.state === "ready")
      .flatMap<ChoiceOption>((tool) => {
        const models = tool.models && tool.models.length > 0 ? tool.models : ["default"];
        return models.map((model) => ({
          providerId: `cli:${tool.id}`,
          model,
          key: `cli:${tool.id}|${model}`,
          label: `${model} · ${tool.name}`,
        }));
      });

    setOptions([...groups.flat(), ...cliModelOptions]);
    void loadCapabilities();
  }, [loadCapabilities]);

  useEffect(() => {
    let active = true;
    const poll = () => {
      fetchHealth()
        .then((res) => {
          if (active) setHealth(res);
        })
        .catch(() => {
          if (active) setHealth(null);
        });
    };
    poll();
    const timer = window.setInterval(poll, 10_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    void loadWorkspaceMeta().catch(() => undefined);
  }, [loadWorkspaceMeta]);

  // Global kısayollar: Ctrl+K, Ctrl+1..6, Ctrl+?
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "/" || e.key === "?")) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const map: Record<string, WorkspaceId> = {
          "1": "studio",
          "2": "automation",
          "3": "team",
          "4": "knowledge",
          "5": "ops",
          "6": "settings",
        };
        if (e.key in map) {
          e.preventDefault();
          selectWorkspace(map[e.key]);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectWorkspace]);

  function handleUseCliInChat(toolId: string) {
    const matching = options.find((o) => o.providerId === `cli:${toolId}`);
    const key = matching?.key ?? `cli:${toolId}|default`;
    setExternalCliModelKey({ id: Date.now(), key });
    navigate({ workspace: "studio" });
  }

  function handleLaunchTaskFromPalette(prompt: string) {
    setExternalPromptRequest({ id: Date.now(), prompt });
    navigate({ workspace: "studio" });
  }

  const activeWorkspaceMeta =
    WORKSPACE_NAV.find((w) => w.id === route.workspace) ?? WORKSPACE_NAV[0];
  const currentSubTab =
    route.workspace === "studio"
      ? undefined
      : route.subTab ?? DEFAULT_SUBTAB[route.workspace];

  function renderNonStudioWorkspace() {
    if (route.workspace === "automation") {
      const tab = (currentSubTab as AutomationTab) || "workflows";
      return (
        <div className="workspace-view">
          <SubTabs<AutomationTab>
            activeId={tab}
            onChange={(subTab) => navigate({ workspace: "automation", subTab })}
            items={[
              { id: "workflows", label: "İş Akışları (AI Chains)", icon: "⚡" },
              { id: "assistant", label: "Kişisel Asistan", icon: "✦" },
            ]}
          />
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
            {tab === "workflows" ? (
              <WorkflowsPanel
                agents={agents}
                cliTools={cliTools}
                modelOptions={options}
                defaultModelKey={
                  orchestratorSettings.providerId && orchestratorSettings.model
                    ? `${orchestratorSettings.providerId}|${orchestratorSettings.model}`
                    : options[0]?.key ?? ""
                }
                workspaceDir={workspaceDir}
                onWorkspaceChange={setWorkspaceDir}
              />
            ) : (
              <AssistantPanel modelOptions={options} workspaceDir={workspaceDir} />
            )}
          </div>
        </div>
      );
    }

    if (route.workspace === "team") {
      const tab = (currentSubTab as TeamTab) || "agents";
      return (
        <div className="workspace-view">
          <SubTabs<TeamTab>
            activeId={tab}
            onChange={(subTab) => {
              navigate({ workspace: "team", subTab });
              if (subTab === "memory") void loadCapabilities();
            }}
            items={[
              { id: "agents", label: "Ajan Kütüphanesi", count: agents.length },
              { id: "inbox", label: "Rol İş Kutusu" },
              { id: "memory", label: "Yetenek & Performans", count: capabilityProfiles.length },
            ]}
          />
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
            {tab === "memory" ? (
              <MemoryPanel
                profiles={capabilityProfiles}
                domainLabels={domainLabels}
                onRefresh={loadCapabilities}
                onBackToCanvas={() => navigate({ workspace: "studio" })}
              />
            ) : (
              <AgentsPanel
                agents={agents}
                availableTools={availableTools}
                modelOptions={options}
                onChanged={() => loadWorkspaceMeta()}
                initialTab={tab === "inbox" ? "inbox" : "agents"}
                hideInternalTabs
              />
            )}
          </div>
        </div>
      );
    }

    if (route.workspace === "knowledge") {
      const tab = (currentSubTab as KnowledgeTab) || "rag";
      return (
        <div className="workspace-view">
          <SubTabs<KnowledgeTab>
            activeId={tab}
            onChange={(subTab) => navigate({ workspace: "knowledge", subTab })}
            items={[
              { id: "rag", label: "Klasör İndeksleri & Arama" },
              { id: "decisions", label: "Kısa Bellek & Proje Kararları" },
            ]}
          />
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
            {tab === "rag" ? (
              <RagPanel workspaceDir={workspaceDir} onWorkspaceChange={setWorkspaceDir} />
            ) : (
              <KnowledgeDecisionsPanel />
            )}
          </div>
        </div>
      );
    }

    if (route.workspace === "ops") {
      const tab = (currentSubTab as OpsTab) || "overview";
      return (
        <div className="workspace-view">
          <SubTabs<OpsTab>
            activeId={tab}
            onChange={(subTab) => navigate({ workspace: "ops", subTab })}
            items={[
              { id: "overview", label: "Canlı Özet & Kurtarma" },
              { id: "traces", label: "Çalıştırmalar & OTel İzleri" },
              { id: "audit", label: "Komut Denetim Günlüğü" },
            ]}
          />
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
            {tab === "audit" ? (
              <SecurityPanel section="audit" />
            ) : (
              <OpsPanel section={tab} />
            )}
          </div>
        </div>
      );
    }

    // settings
    const tab = (currentSubTab as SettingsTab) || "providers";
    const readyCliCount = cliTools.filter((t) => t.state === "ready").length;
    return (
      <div className="workspace-view">
        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Sistem Ayarları">
            <div className="settings-nav-section">Modeller & Araçlar</div>
            <button
              type="button"
              className={`settings-nav-item ${tab === "providers" ? "active" : ""}`}
              onClick={() => navigate({ workspace: "settings", subTab: "providers" })}
            >
              <span>Sağlayıcılar & Modeller</span>
              <span className="ui-subtab-count">{providers.length}</span>
            </button>
            <button
              type="button"
              className={`settings-nav-item ${tab === "cli-tools" ? "active" : ""}`}
              onClick={() => navigate({ workspace: "settings", subTab: "cli-tools" })}
            >
              <span>CLI Araçları</span>
              <span className="ui-subtab-count">{readyCliCount}</span>
            </button>
            <button
              type="button"
              className={`settings-nav-item ${tab === "compare" ? "active" : ""}`}
              onClick={() => navigate({ workspace: "settings", subTab: "compare" })}
            >
              <span>Karşılaştırma Labı</span>
            </button>

            <div className="settings-nav-section">Güvenlik & Kurallar</div>
            <button
              type="button"
              className={`settings-nav-item ${tab === "security" ? "active" : ""}`}
              onClick={() => navigate({ workspace: "settings", subTab: "security" })}
            >
              <span>Güvenlik & Sandbox</span>
            </button>
            <button
              type="button"
              className={`settings-nav-item ${tab === "hooks" ? "active" : ""}`}
              onClick={() => navigate({ workspace: "settings", subTab: "hooks" })}
            >
              <span>Komut Hook'ları</span>
            </button>

            <div className="settings-nav-section">Uygulama</div>
            <button
              type="button"
              className={`settings-nav-item ${tab === "about" ? "active" : ""}`}
              onClick={() => navigate({ workspace: "settings", subTab: "about" })}
            >
              <span>Hakkında</span>
            </button>
          </nav>

          <div className="settings-content">
            {tab === "providers" && (
              <ProvidersPanel
                providers={providers}
                defaults={defaults}
                ollama={ollama}
                modelOptions={options}
                orchestratorSettings={orchestratorSettings}
                onChanged={() => loadWorkspaceMeta()}
              />
            )}
            {tab === "cli-tools" && (
              <CliToolsPanel
                tools={cliTools}
                onRefresh={() => loadWorkspaceMeta()}
                onUseInChat={handleUseCliInChat}
              />
            )}
            {tab === "compare" && (
              <ComparePanel
                tools={cliTools}
                workspaceDir={workspaceDir}
                onWorkspaceChange={setWorkspaceDir}
              />
            )}
            {tab === "security" && (
              <SecurityPanel
                section="policy"
                onOpenAgents={() => navigate({ workspace: "team", subTab: "agents" })}
              />
            )}
            {tab === "hooks" && <HooksPanel workspaceDir={workspaceDir} />}
            {tab === "about" && (
              <SettingsAboutPanel
                theme={theme}
                onChangeTheme={handleChangeTheme}
                modelOptions={options}
                orchestratorSettings={orchestratorSettings}
                workspaceDir={workspaceDir}
                onWorkspaceChange={setWorkspaceDir}
                onRefresh={loadWorkspaceMeta}
                onOpenOnboarding={() => setOnboardingOpen(true)}
              />
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <ActivityRail
        activeWorkspace={route.workspace}
        activeSubTab={currentSubTab}
        backendHealthy={health?.status === "hazir"}
        isDesktop={isDesktop}
        theme={theme}
        onToggleTheme={toggleTheme}
        onSelectWorkspace={selectWorkspace}
        onNavigate={navigate}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <div className="shell-main">
        {/* Stüdyo her zaman bağlı kalır ki canlı SSE akışı ve CLI tamponları sekme değişiminde kaybolmasın */}
        <div
          style={{
            display: route.workspace === "studio" ? "flex" : "none",
            flex: 1,
            minHeight: 0,
            minWidth: 0,
          }}
        >
          <AgentGridStudio
            agents={agents}
            cliTools={cliTools}
            modelOptions={options}
            orchestratorSettings={orchestratorSettings}
            workspaceDir={workspaceDir}
            onWorkspaceChange={setWorkspaceDir}
            backendHealthy={health?.status === "hazir"}
            secondaryView={null}
            onChangeSecondaryView={handleLegacySecondaryView}
            renderSecondaryPanel={() => null}
            onRefreshAgents={() => loadWorkspaceMeta()}
            embeddedInShell
            externalPromptRequest={externalPromptRequest}
            externalCliModelKey={externalCliModelKey}
            topRightSlot={<ActionCenter onNavigate={navigate} />}
          />
        </div>

        {route.workspace !== "studio" && (
          <>
            <header className="shell-topbar">
              <div className="shell-topbar-left">
                <div className="shell-breadcrumb">
                  <span className="shell-breadcrumb-root">{activeWorkspaceMeta.label}</span>
                  {currentSubTab && (
                    <>
                      <span className="shell-breadcrumb-sep">/</span>
                      <span className="shell-breadcrumb-current">
                        {SUBTAB_LABELS[currentSubTab] ?? currentSubTab}
                      </span>
                    </>
                  )}
                </div>
                <WorkspaceChip value={workspaceDir} onChange={setWorkspaceDir} />
              </div>

              <div className="shell-topbar-right">
                <button
                  type="button"
                  className="ui-btn ui-btn--sm"
                  onClick={() => navigate({ workspace: "studio" })}
                >
                  ← Stüdyo
                </button>
                <ActionCenter onNavigate={navigate} />
              </div>
            </header>

            {renderNonStudioWorkspace()}
          </>
        )}
      </div>

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        onNavigate={navigate}
        onLaunchTask={handleLaunchTaskFromPalette}
      />

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <OnboardingModal
        open={onboardingOpen}
        theme={theme}
        onChangeTheme={handleChangeTheme}
        providers={providers}
        ollama={ollama}
        cliTools={cliTools}
        modelOptions={options}
        orchestratorSettings={orchestratorSettings}
        workspaceDir={workspaceDir}
        onWorkspaceChange={setWorkspaceDir}
        onRefresh={loadWorkspaceMeta}
        onComplete={closeOnboarding}
        onSkip={closeOnboarding}
      />
    </div>
  );
}

export default App;
