import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createChat,
  fetchAgents,
  fetchChats,
  fetchCliTools,
  fetchHealth,
  fetchMessages,
  fetchModels,
  fetchOllamaStatus,
  fetchProviders,
  fetchTools,
  respondToApproval,
  sendMessage,
  type Agent,
  type ApprovalRequest,
  type ChatSummary,
  type CliToolStatus,
  type HealthResponse,
  type Message,
  type ModelChoice,
  type OllamaStatus,
  type Provider,
  type ProviderKind,
  type ToolInfo,
  type ToolName,
} from "./api";
import { AgentsPanel } from "./components/AgentsPanel";
import { CliToolsPanel } from "./components/CliToolsPanel";
import { ComparePanel } from "./components/ComparePanel";
import { OrchestratorPanel } from "./components/OrchestratorPanel";
import { ProvidersPanel } from "./components/ProvidersPanel";
import { WorkflowsPanel } from "./components/WorkflowsPanel";
import "./App.css";

type ChoiceOption = ModelChoice & { key: string; label: string };
type PanelView =
  | "orchestrator"
  | "chat"
  | "providers"
  | "agents"
  | "cli-tools"
  | "compare"
  | "workflows";
type ToolActivity = {
  id: string;
  name: ToolName;
  args: Record<string, unknown>;
  status: "running" | "done" | "error";
  output?: string;
};

const choiceKey = (choice: ModelChoice) => `${choice.providerId}|${choice.model}`;

function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [defaults, setDefaults] = useState<Record<ProviderKind, string>>({
    ollama: "http://127.0.0.1:11434",
    "openai-compatible": "https://api.openai.com/v1",
  });
  const [ollama, setOllama] = useState<OllamaStatus | null>(null);
  const [options, setOptions] = useState<ChoiceOption[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const [draft, setDraft] = useState("");
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [panelView, setPanelView] = useState<PanelView>("orchestrator");
  const [agents, setAgents] = useState<Agent[]>([]);
  const [availableTools, setAvailableTools] = useState<ToolInfo[]>([]);
  const [cliTools, setCliTools] = useState<CliToolStatus[]>([]);
  const [selectedCliToolId, setSelectedCliToolId] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [workspaceDir, setWorkspaceDir] = useState("");
  const [toolActivities, setToolActivities] = useState<ToolActivity[]>([]);
  const [pendingApproval, setPendingApproval] = useState<ApprovalRequest | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  const selectedOption = useMemo(
    () => options.find((option) => option.key === selectedKey) ?? null,
    [options, selectedKey],
  );

  const selectedAgent = useMemo(
    () => agents.find((agent) => agent.id === selectedAgentId) ?? null,
    [agents, selectedAgentId],
  );

  const selectedCliTool = useMemo(
    () => cliTools.find((tool) => tool.id === selectedCliToolId) ?? null,
    [cliTools, selectedCliToolId],
  );

  const readyCliTools = useMemo(
    () => cliTools.filter((tool) => tool.state === "ready"),
    [cliTools],
  );

  const refreshHealth = useCallback(async () => {
    try {
      setHealth(await fetchHealth());
      setBackendError(null);
    } catch (error) {
      setHealth(null);
      setBackendError(error instanceof Error ? error.message : "Arka uca bağlanılamadı.");
    }
  }, []);

  const refreshProviders = useCallback(async () => {
    const data = await fetchProviders();
    setProviders(data.providers);
    setDefaults(data.defaults);

    const results = await Promise.allSettled(
      data.providers.map(async (provider) => {
        const { models } = await fetchModels(provider.id);
        return models.map<ChoiceOption>((model) => ({
          providerId: provider.id,
          model,
          key: choiceKey({ providerId: provider.id, model }),
          label: `${model} · ${provider.name}`,
        }));
      }),
    );
    const flattened = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
    setOptions(flattened);
    setSelectedKey((current) =>
      flattened.some((option) => option.key === current) ? current : (flattened[0]?.key ?? ""),
    );
  }, []);

  const refreshOllama = useCallback(async () => {
    try {
      setOllama(await fetchOllamaStatus());
    } catch {
      setOllama({ reachable: false, baseUrl: "", modelCount: 0 });
    }
  }, []);

  const refreshChats = useCallback(async () => {
    const { chats: list } = await fetchChats();
    setChats(list);
    return list;
  }, []);

  const refreshAgents = useCallback(async () => {
    const data = await fetchAgents();
    setAgents(data.agents);
    setAvailableTools(data.availableTools);
  }, []);

  const refreshCliTools = useCallback(async () => {
    const data = await fetchCliTools();
    setCliTools(data.tools);
  }, []);

  const loadMessages = useCallback(async (chatId: string) => {
    const { messages: list } = await fetchMessages(chatId);
    setMessages(list);
  }, []);

  // İlk yükleme ve periyodik sağlık kontrolü.
  useEffect(() => {
    void refreshHealth();
    void refreshProviders().catch(() => undefined);
    void refreshOllama();
    void refreshChats().catch(() => undefined);
    void refreshAgents().catch(() => undefined);
    void refreshCliTools().catch(() => undefined);
    void fetchTools()
      .then((data) => setWorkspaceDir((current) => current || data.defaultWorkspaceDir))
      .catch(() => undefined);
    const timer = window.setInterval(() => void refreshHealth(), 5000);
    return () => window.clearInterval(timer);
  }, [refreshHealth, refreshProviders, refreshOllama, refreshChats, refreshAgents, refreshCliTools]);

  // Sohbet seçildiğinde mesajları, son ajanı ve son modeli yükle.
  useEffect(() => {
    if (!activeChatId) {
      setMessages([]);
      return;
    }
    void loadMessages(activeChatId);
    const chat = chats.find((item) => item.id === activeChatId);
    if (chat) {
      setSelectedAgentId(chat.agentId ?? "");
      if (chat.providerId && chat.model) {
        setSelectedKey(choiceKey({ providerId: chat.providerId, model: chat.model }));
      }
    }
    // chats bilinçli olarak bağımlılıkta değil: yalnızca sohbet değişince çalışır.
  }, [activeChatId, loadMessages]);

  function handleAgentChange(nextId: string) {
    setSelectedAgentId(nextId);
    const nextAgent = agents.find((agent) => agent.id === nextId);
    if (nextAgent?.providerId && nextAgent.model) {
      const nextKey = choiceKey({ providerId: nextAgent.providerId, model: nextAgent.model });
      if (options.some((option) => option.key === nextKey)) {
        setSelectedKey(nextKey);
      }
    }
  }

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, streamingText]);

  async function newChat() {
    setSendError(null);
    const { chat } = await createChat();
    await refreshChats();
    setActiveChatId(chat.id);
  }

  async function send() {
    const content = draft.trim();
    if (!content || streamingText !== null) {
      return;
    }
    const usingCli = Boolean(selectedCliTool && selectedCliTool.state === "ready");
    if (!usingCli && !selectedOption) {
      setSendError("Önce bir model ya da hazır bir oturumlu araç seçin.");
      return;
    }

    setSendError(null);
    setDraft("");

    let chatId = activeChatId;
    if (!chatId) {
      const { chat } = await createChat();
      chatId = chat.id;
      setActiveChatId(chat.id);
    }

    const optimistic: Message = {
      id: `local-${Date.now()}`,
      chatId,
      role: "user",
      content,
      model: null,
      createdAt: new Date().toISOString(),
    };
    setMessages((current) => [...current, optimistic]);
    setStreamingText("");
    setToolActivities([]);
    setPendingApproval(null);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await sendMessage(
        chatId,
        usingCli
          ? {
              content,
              cliToolId: selectedCliTool!.id,
              workspaceDir: workspaceDir.trim() || undefined,
            }
          : {
              content,
              providerId: selectedOption!.providerId,
              model: selectedOption!.model,
              agentId: selectedAgentId || null,
              workspaceDir: workspaceDir.trim() || undefined,
            },
        (event) => {
          if (event.type === "delta") {
            setStreamingText((current) => (current ?? "") + event.text);
          } else if (event.type === "tool_call") {
            setToolActivities((current) => [
              ...current,
              { id: event.id, name: event.name, args: event.args, status: "running" },
            ]);
          } else if (event.type === "tool_result") {
            setToolActivities((current) =>
              current.map((item) =>
                item.id === event.id
                  ? { ...item, status: event.ok ? "done" : "error", output: event.output }
                  : item,
              ),
            );
          } else if (event.type === "approval_required") {
            setPendingApproval({
              approvalId: event.approvalId,
              toolName: event.toolName,
              args: event.args,
              summary: event.summary,
            });
          } else if (event.type === "error") {
            setSendError(event.message);
          }
        },
        controller.signal,
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        setSendError(error instanceof Error ? error.message : "Mesaj gönderilemedi.");
      }
    } finally {
      abortRef.current = null;
      setStreamingText(null);
      setPendingApproval(null);
      await loadMessages(chatId);
      await refreshChats();
    }
  }

  async function decideApproval(approved: boolean) {
    if (!pendingApproval || approvalBusy) {
      return;
    }
    setApprovalBusy(true);
    try {
      await respondToApproval(pendingApproval.approvalId, approved);
      setPendingApproval(null);
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "Onay gönderilemedi.");
    } finally {
      setApprovalBusy(false);
    }
  }

  function stop() {
    abortRef.current?.abort();
  }

  const noProviders = providers.length === 0;
  const canChat = !noProviders || readyCliTools.length > 0;
  const usingCliMode = Boolean(selectedCliTool && selectedCliTool.state === "ready");

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="sidebar-head">
          <strong>Çok Ajanlı Çalışma Alanı</strong>
        </div>
        <div className="sidebar-nav">
          <button
            type="button"
            className={panelView === "orchestrator" ? "nav-btn active nav-span" : "nav-btn ghost nav-span"}
            onClick={() => setPanelView("orchestrator")}
          >
            Yönetici (Otonom)
          </button>
          <button
            type="button"
            className={panelView === "agents" ? "nav-btn active" : "nav-btn ghost"}
            onClick={() => setPanelView((v) => (v === "agents" ? "chat" : "agents"))}
          >
            Ajanlar
          </button>
          <button
            type="button"
            className={panelView === "providers" ? "nav-btn active" : "nav-btn ghost"}
            onClick={() => setPanelView((v) => (v === "providers" ? "chat" : "providers"))}
          >
            Sağlayıcılar
          </button>
          <button
            type="button"
            className={panelView === "cli-tools" ? "nav-btn active" : "nav-btn ghost"}
            onClick={() => setPanelView((v) => (v === "cli-tools" ? "chat" : "cli-tools"))}
          >
            Oturumlu araçlar
          </button>
          <button
            type="button"
            className={panelView === "compare" ? "nav-btn active" : "nav-btn ghost"}
            onClick={() => setPanelView((v) => (v === "compare" ? "chat" : "compare"))}
          >
            Karşılaştır
          </button>
          <button
            type="button"
            className={panelView === "workflows" ? "nav-btn active nav-span" : "nav-btn ghost nav-span"}
            onClick={() => setPanelView((v) => (v === "workflows" ? "chat" : "workflows"))}
          >
            İş akışları
          </button>
        </div>
        <button
          type="button"
          className="new-chat"
          onClick={() => {
            setPanelView("chat");
            void newChat();
          }}
        >
          + Yeni sohbet
        </button>
        <ul className="chat-list">
          {chats.map((chat) => (
            <li key={chat.id}>
              <button
                type="button"
                className={chat.id === activeChatId && panelView === "chat" ? "chat-item active" : "chat-item"}
                onClick={() => {
                  setPanelView("chat");
                  setActiveChatId(chat.id);
                }}
              >
                <span>{chat.title}</span>
                {chat.model && <small>{chat.model}</small>}
              </button>
            </li>
          ))}
        </ul>
        <footer className="sidebar-foot">
          <span className={`dot ${health ? "ok" : "bad"}`} />
          {health ? "Arka uç hazır" : backendError ? "Arka uç kapalı" : "Bağlanıyor…"}
        </footer>
      </aside>

      <main className="main">
        {panelView === "orchestrator" ? (
          <OrchestratorPanel
            agents={agents}
            cliTools={cliTools}
            modelOptions={options}
            workspaceDir={workspaceDir}
            onWorkspaceChange={setWorkspaceDir}
          />
        ) : panelView === "providers" ? (
          <ProvidersPanel
            providers={providers}
            defaults={defaults}
            ollama={ollama}
            onChanged={async () => {
              await refreshProviders();
              await refreshOllama();
            }}
          />
        ) : panelView === "agents" ? (
          <AgentsPanel
            agents={agents}
            availableTools={availableTools}
            modelOptions={options}
            onChanged={refreshAgents}
          />
        ) : panelView === "cli-tools" ? (
          <CliToolsPanel
            tools={cliTools}
            onRefresh={refreshCliTools}
            onUseInChat={(toolId) => {
              setSelectedCliToolId(toolId);
              setPanelView("chat");
            }}
          />
        ) : panelView === "compare" ? (
          <ComparePanel
            tools={cliTools}
            workspaceDir={workspaceDir}
            onWorkspaceChange={setWorkspaceDir}
          />
        ) : panelView === "workflows" ? (
          <WorkflowsPanel
            agents={agents}
            cliTools={cliTools}
            modelOptions={options}
            defaultModelKey={selectedKey}
            workspaceDir={workspaceDir}
            onWorkspaceChange={setWorkspaceDir}
          />
        ) : (
          <>
            <header className="toolbar">
              <label className="picker">
                Kanal
                <select
                  value={selectedCliToolId}
                  onChange={(e) => setSelectedCliToolId(e.target.value)}
                >
                  <option value="">Model geçidi (API / Ollama)</option>
                  {cliTools.map((tool) => (
                    <option key={tool.id} value={tool.id} disabled={tool.state !== "ready"}>
                      {tool.name} ({tool.state === "ready" ? "Hazır" : tool.state === "auth_required" ? "Giriş gerekli" : "Yok"})
                    </option>
                  ))}
                </select>
              </label>

              {!usingCliMode && (
                <>
                  <label className="picker">
                    Ajan
                    <select
                      value={selectedAgentId}
                      onChange={(e) => handleAgentChange(e.target.value)}
                    >
                      <option value="">Ajan yok (yalnızca model)</option>
                      {agents.map((agent) => (
                        <option key={agent.id} value={agent.id}>
                          {agent.name} · {agent.role}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="picker">
                    Model
                    <select
                      value={selectedKey}
                      onChange={(e) => setSelectedKey(e.target.value)}
                      disabled={options.length === 0}
                    >
                      {options.length === 0 && <option value="">Model yok</option>}
                      {options.map((option) => (
                        <option key={option.key} value={option.key}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}

              {(usingCliMode || (selectedAgent && selectedAgent.tools.length > 0)) && (
                <label className="picker workspace-picker">
                  Klasör
                  <input
                    value={workspaceDir}
                    onChange={(e) => setWorkspaceDir(e.target.value)}
                    placeholder="Çalışma klasörü"
                  />
                </label>
              )}
            </header>

            {!canChat && (
              <div className="empty-state">
                <h2>Henüz model sağlayıcısı veya hazır araç yok</h2>
                <p>
                  Yerel model için Ollama, bulut için OpenAI uyumlu API ekleyin ya da makinedeki
                  oturumlu araçları kontrol edin.
                </p>
                <div className="row-actions">
                  <button type="button" onClick={() => setPanelView("providers")}>
                    Sağlayıcı ekle
                  </button>
                  <button type="button" className="ghost" onClick={() => setPanelView("cli-tools")}>
                    Oturumlu araçlar
                  </button>
                </div>
              </div>
            )}

            {canChat && messages.length === 0 && streamingText === null && (
              <div className="empty-state">
                <h2>Yeni bir konuşma başlatın</h2>
                <p>
                  {usingCliMode
                    ? `${selectedCliTool?.name} oturumu seçili. Görevinizi yazın.`
                    : "Model veya oturumlu araç seçip mesajınızı yazın."}
                </p>
              </div>
            )}

            <div className="thread">
              {messages.map((message) => (
                <article key={message.id} className={`bubble ${message.role}`}>
                  <div className="role">
                    {message.role === "user" ? "Siz" : (message.model ?? "Asistan")}
                  </div>
                  <p>{message.content}</p>
                </article>
              ))}
              {toolActivities.length > 0 && (
                <div className="tool-log">
                  {toolActivities.map((item) => (
                    <div key={item.id} className={`tool-card ${item.status}`}>
                      <div className="tool-head">
                        <strong>{item.name}</strong>
                        <span className="muted small">
                          {item.status === "running"
                            ? "Çalışıyor…"
                            : item.status === "done"
                              ? "Tamamlandı"
                              : "Hata / Reddedildi"}
                        </span>
                      </div>
                      <pre className="tool-args">{JSON.stringify(item.args, null, 2)}</pre>
                      {item.output && (
                        <pre className="tool-output">
                          {item.output.length > 400 ? `${item.output.slice(0, 400)}…` : item.output}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {streamingText !== null && (
                <article className="bubble assistant streaming">
                  <div className="role">
                    {usingCliMode
                      ? `${selectedCliTool?.name} (oturumlu)`
                      : selectedAgent
                        ? `${selectedAgent.name} · ${selectedOption?.model ?? ""}`
                        : (selectedOption?.model ?? "Asistan")}
                  </div>
                  <p>{streamingText || "…"}</p>
                </article>
              )}
              <div ref={threadEndRef} />
            </div>

            {sendError && <p className="error banner">{sendError}</p>}

            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                placeholder="Mesajınızı yazın… (Enter gönderir, Shift+Enter yeni satır)"
                rows={3}
                disabled={!canChat}
              />
              {streamingText !== null ? (
                <button type="button" className="ghost" onClick={stop}>
                  Durdur
                </button>
              ) : (
                <button type="submit" disabled={!draft.trim() || !canChat}>
                  Gönder
                </button>
              )}
            </form>
          </>
        )}
      </main>

      {pendingApproval && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="approval-title">
          <div className="modal-card">
            <h3 id="approval-title">İşlem onayı gerekiyor</h3>
            <p>{pendingApproval.summary}</p>
            <div className="muted small">Araç: {pendingApproval.toolName}</div>
            <pre className="tool-args">{JSON.stringify(pendingApproval.args, null, 2)}</pre>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={approvalBusy}
                onClick={() => void decideApproval(false)}
              >
                Reddet
              </button>
              <button
                type="button"
                className="primary"
                disabled={approvalBusy}
                onClick={() => void decideApproval(true)}
              >
                Onayla ve çalıştır
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
