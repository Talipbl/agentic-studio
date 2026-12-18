import { useCallback, useEffect, useState } from "react";
import {
  fetchAgents,
  fetchCliTools,
  fetchHealth,
  fetchModels,
  fetchOllamaStatus,
  fetchProviders,
  fetchTools,
  type Agent,
  type CliToolStatus,
  type HealthResponse,
  type ModelChoice,
  type OllamaStatus,
  type Provider,
  type ProviderKind,
  type ToolInfo,
} from "./api";
import { AgentGridStudio, type SecondaryView } from "./components/AgentGridStudio";
import { AgentsPanel } from "./components/AgentsPanel";
import { CliToolsPanel } from "./components/CliToolsPanel";
import { ComparePanel } from "./components/ComparePanel";
import { ProvidersPanel } from "./components/ProvidersPanel";
import { WorkflowsPanel } from "./components/WorkflowsPanel";
import "./App.css";

type ChoiceOption = ModelChoice & { key: string; label: string };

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
  const [secondaryView, setSecondaryView] = useState<SecondaryView>(null);

  const loadWorkspaceMeta = useCallback(async () => {
    const [provRes, ollamaRes, agentRes, toolsRes, cliRes] = await Promise.all([
      fetchProviders(),
      fetchOllamaStatus(),
      fetchAgents(),
      fetchTools(),
      fetchCliTools(),
    ]);
    setProviders(provRes.providers);
    setDefaults(provRes.defaults);
    setOllama(ollamaRes);
    setAgents(agentRes.agents);
    setAvailableTools(toolsRes.tools);
    setWorkspaceDir((cur) => cur || toolsRes.defaultWorkspaceDir);
    setCliTools(cliRes.tools);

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
    setOptions(groups.flat());
  }, []);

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

  function renderSecondaryPanel() {
    if (secondaryView === "providers") {
      return (
        <ProvidersPanel
          providers={providers}
          defaults={defaults}
          ollama={ollama}
          onChanged={() => loadWorkspaceMeta()}
        />
      );
    }
    if (secondaryView === "agents") {
      return (
        <AgentsPanel
          agents={agents}
          availableTools={availableTools}
          modelOptions={options}
          onChanged={() => loadWorkspaceMeta()}
        />
      );
    }
    if (secondaryView === "cli-tools") {
      return (
        <CliToolsPanel
          tools={cliTools}
          onRefresh={() => loadWorkspaceMeta()}
          onUseInChat={() => setSecondaryView(null)}
        />
      );
    }
    if (secondaryView === "compare") {
      return (
        <ComparePanel
          tools={cliTools}
          workspaceDir={workspaceDir}
          onWorkspaceChange={setWorkspaceDir}
        />
      );
    }
    if (secondaryView === "workflows") {
      return (
        <WorkflowsPanel
          agents={agents}
          cliTools={cliTools}
          modelOptions={options}
          defaultModelKey={options[0]?.key ?? ""}
          workspaceDir={workspaceDir}
          onWorkspaceChange={setWorkspaceDir}
        />
      );
    }
    return null;
  }

  return (
    <AgentGridStudio
      agents={agents}
      cliTools={cliTools}
      modelOptions={options}
      workspaceDir={workspaceDir}
      onWorkspaceChange={setWorkspaceDir}
      backendHealthy={health?.status === "hazir"}
      secondaryView={secondaryView}
      onChangeSecondaryView={setSecondaryView}
      renderSecondaryPanel={renderSecondaryPanel}
    />
  );
}
export default App;
