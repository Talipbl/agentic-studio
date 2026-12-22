import { useCallback, useEffect, useState } from "react";
import {
  fetchAgents,
  fetchCliTools,
  fetchHealth,
  fetchModels,
  fetchOllamaStatus,
  fetchOrchestratorSettings,
  fetchProviders,
  fetchTools,
  type Agent,
  type CliToolStatus,
  type HealthResponse,
  type ModelChoice,
  type OllamaStatus,
  type OrchestratorSettings,
  type Provider,
  type ProviderKind,
  type ToolInfo,
} from "./api";
import { AgentGridStudio, type SecondaryView } from "./components/AgentGridStudio";
import { AgentsPanel } from "./components/AgentsPanel";
import { AssistantPanel } from "./components/AssistantPanel";
import { CliToolsPanel } from "./components/CliToolsPanel";
import { ComparePanel } from "./components/ComparePanel";
import { ProvidersPanel } from "./components/ProvidersPanel";
import { RagPanel } from "./components/RagPanel";
import { SecurityPanel } from "./components/SecurityPanel";
import { HooksPanel } from "./components/HooksPanel";
import { OpsPanel } from "./components/OpsPanel";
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
  const [orchestratorSettings, setOrchestratorSettings] = useState<OrchestratorSettings>({
    providerId: null,
    model: null,
  });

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
          modelOptions={options}
          orchestratorSettings={orchestratorSettings}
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
    if (secondaryView === "rag") {
      return <RagPanel workspaceDir={workspaceDir} onWorkspaceChange={setWorkspaceDir} />;
    }
    if (secondaryView === "assistant") {
      return <AssistantPanel modelOptions={options} workspaceDir={workspaceDir} />;
    }
    if (secondaryView === "security") {
      return <SecurityPanel />;
    }
    if (secondaryView === "hooks") {
      return <HooksPanel workspaceDir={workspaceDir} />;
    }
    if (secondaryView === "ops") {
      return <OpsPanel />;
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
      orchestratorSettings={orchestratorSettings}
      workspaceDir={workspaceDir}
      onWorkspaceChange={setWorkspaceDir}
      backendHealthy={health?.status === "hazir"}
      secondaryView={secondaryView}
      onChangeSecondaryView={setSecondaryView}
      renderSecondaryPanel={renderSecondaryPanel}
      onRefreshAgents={() => loadWorkspaceMeta()}
    />
  );
}
export default App;
