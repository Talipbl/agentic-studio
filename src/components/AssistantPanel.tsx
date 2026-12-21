import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createAssistantNote,
  createAssistantTodo,
  createCalendarEvent,
  createCalendarSource,
  createChat,
  createRecurringTask,
  deleteAssistantNote,
  deleteAssistantTodo,
  deleteCalendarEvent,
  deleteCalendarSource,
  deleteRecurringTask,
  fetchAssistantNotes,
  fetchAssistantTodos,
  fetchCalendarEvents,
  fetchCalendarSources,
  fetchRecurringTasks,
  respondToApproval,
  runRecurringTaskNow,
  sendMessage,
  syncCalendarSource,
  toggleAssistantTodo,
  updateAssistantNote,
  updateRecurringTask,
  type ApprovalRequest,
  type AssistantNote,
  type AssistantRecurringTask,
  type AssistantTodo,
  type CalendarEvent,
  type CalendarSource,
  type CalendarSourceKind,
  type ModelChoice,
  type RecurringSchedule,
  type TodoPriority,
} from "../api";

type ChoiceOption = ModelChoice & { key: string; label: string };

type Props = {
  modelOptions: ChoiceOption[];
  workspaceDir: string;
};

type TabId = "chat" | "notes" | "todos" | "recurring" | "calendar";

type ChatBubble = {
  id: string;
  role: "user" | "assistant" | "tool";
  text: string;
  toolName?: string;
  ok?: boolean;
};

const SCHEDULE_LABELS: Record<RecurringSchedule, string> = {
  daily: "Her gün",
  weekdays: "Hafta içi",
  weekly: "Haftalık",
  monthly: "Aylık",
};

const PRIORITY_LABELS: Record<TodoPriority, string> = {
  low: "Düşük",
  normal: "Normal",
  high: "Yüksek",
};

export function AssistantPanel({ modelOptions, workspaceDir }: Props) {
  const [tab, setTab] = useState<TabId>("chat");
  const [error, setError] = useState<string | null>(null);

  // Notes state
  const [notes, setNotes] = useState<AssistantNote[]>([]);
  const [noteQuery, setNoteQuery] = useState("");
  const [noteTitle, setNoteTitle] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [noteTags, setNoteTags] = useState("");

  // Todos state
  const [todos, setTodos] = useState<AssistantTodo[]>([]);
  const [todoFilter, setTodoFilter] = useState<"all" | "open" | "done">("open");
  const [todoTitle, setTodoTitle] = useState("");
  const [todoNotes, setTodoNotes] = useState("");
  const [todoPriority, setTodoPriority] = useState<TodoPriority>("normal");
  const [todoDueAt, setTodoDueAt] = useState("");

  // Recurring state
  const [recurring, setRecurring] = useState<AssistantRecurringTask[]>([]);
  const [recTitle, setRecTitle] = useState("");
  const [recDesc, setRecDesc] = useState("");
  const [recSchedule, setRecSchedule] = useState<RecurringSchedule>("daily");
  const [recTime, setRecTime] = useState("09:00");

  // Calendar state
  const [calSources, setCalSources] = useState<CalendarSource[]>([]);
  const [calEvents, setCalEvents] = useState<CalendarEvent[]>([]);
  const [calConnected, setCalConnected] = useState(false);
  const [calName, setCalName] = useState("");
  const [calKind, setCalKind] = useState<CalendarSourceKind>("ics_url");
  const [calUri, setCalUri] = useState("");
  const [evTitle, setEvTitle] = useState("");
  const [evStart, setEvStart] = useState(() => {
    const d = new Date(Date.now() + 3600_000);
    d.setMinutes(0, 0, 0);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  });
  const [evLocation, setEvLocation] = useState("");

  // Quick assistant chat state
  const providerModels = useMemo(
    () => modelOptions.filter((m) => !m.providerId.startsWith("cli:")),
    [modelOptions],
  );
  const [selectedModelKey, setSelectedModelKey] = useState("");
  const [chatId, setChatId] = useState<string | null>(null);
  const [bubbles, setBubbles] = useState<ChatBubble[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<ApprovalRequest | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!selectedModelKey && providerModels.length > 0) {
      setSelectedModelKey(providerModels[0].key);
    } else if (!selectedModelKey && modelOptions.length > 0) {
      setSelectedModelKey(modelOptions[0].key);
    }
  }, [modelOptions, providerModels, selectedModelKey]);

  const refreshAll = useCallback(async () => {
    try {
      const [nRes, tRes, rRes, sRes, eRes] = await Promise.all([
        fetchAssistantNotes(noteQuery),
        fetchAssistantTodos(todoFilter),
        fetchRecurringTasks(),
        fetchCalendarSources(),
        fetchCalendarEvents(14),
      ]);
      setNotes(nRes.notes);
      setTodos(tRes.todos);
      setRecurring(rRes.tasks);
      setCalSources(sRes.sources);
      setCalEvents(eRes.events);
      setCalConnected(eRes.connected);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Asistan verileri yüklenemedi.");
    }
  }, [noteQuery, todoFilter]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  /* ---- Notes actions ---- */
  async function handleAddNote(e: React.FormEvent) {
    e.preventDefault();
    if (!noteContent.trim() && !noteTitle.trim()) return;
    setError(null);
    try {
      await createAssistantNote({
        title: noteTitle.trim() || undefined,
        content: noteContent.trim() || noteTitle.trim(),
        tags: noteTags,
      });
      setNoteTitle("");
      setNoteContent("");
      setNoteTags("");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Not kaydedilemedi.");
    }
  }

  /* ---- Todos actions ---- */
  async function handleAddTodo(e: React.FormEvent) {
    e.preventDefault();
    if (!todoTitle.trim()) return;
    setError(null);
    try {
      await createAssistantTodo({
        title: todoTitle.trim(),
        notes: todoNotes.trim(),
        priority: todoPriority,
        dueAt: todoDueAt.trim() || null,
      });
      setTodoTitle("");
      setTodoNotes("");
      setTodoDueAt("");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Yapılacak eklenemedi.");
    }
  }

  /* ---- Recurring actions ---- */
  async function handleAddRecurring(e: React.FormEvent) {
    e.preventDefault();
    if (!recTitle.trim()) return;
    setError(null);
    try {
      await createRecurringTask({
        title: recTitle.trim(),
        description: recDesc.trim(),
        schedule: recSchedule,
        timeOfDay: recTime,
      });
      setRecTitle("");
      setRecDesc("");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Tekrarlayan görev eklenemedi.");
    }
  }

  /* ---- Calendar actions ---- */
  async function handleAddCalendarSource(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await createCalendarSource({
        name: calName.trim() || (calKind === "manual" ? "Yerel Takvim" : "Takvim"),
        kind: calKind,
        sourceUri: calKind === "manual" ? "" : calUri.trim(),
      });
      setCalName("");
      setCalUri("");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Takvim bağlanamadı.");
    }
  }

  async function handleAddManualEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!evTitle.trim() || !evStart) return;
    setError(null);
    try {
      await createCalendarEvent({
        title: evTitle.trim(),
        startAt: new Date(evStart).toISOString(),
        location: evLocation.trim() || undefined,
      });
      setEvTitle("");
      setEvLocation("");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Etkinlik eklenemedi.");
    }
  }

  /* ---- Quick Assistant Chat ---- */
  function startNewChat() {
    abortRef.current?.abort();
    setChatId(null);
    setBubbles([]);
    setPendingApproval(null);
    setChatBusy(false);
  }

  async function handleSendChat(e: React.FormEvent) {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text || chatBusy) return;

    const chosen = modelOptions.find((m) => m.key === selectedModelKey);
    if (!chosen) {
      setError("Asistan sohbeti için önce bir model seçin (Sağlayıcılar panelinden Ollama veya API ekleyin).");
      return;
    }

    setError(null);
    setChatInput("");
    setChatBusy(true);

    const userBubbleId = `u-${Date.now()}`;
    const assistantBubbleId = `a-${Date.now()}`;
    setBubbles((prev) => [
      ...prev,
      { id: userBubbleId, role: "user", text },
      { id: assistantBubbleId, role: "assistant", text: "" },
    ]);

    try {
      let activeChatId = chatId;
      if (!activeChatId) {
        const created = await createChat();
        activeChatId = created.chat.id;
        setChatId(activeChatId);
      }

      const controller = new AbortController();
      abortRef.current = controller;

      const isCli = chosen.providerId.startsWith("cli:");
      const payload = isCli
        ? {
            content: text,
            agentId: "builtin-asistan",
            cliToolId: chosen.providerId.slice(4),
            cliModel: chosen.model === "default" ? undefined : chosen.model,
            workspaceDir,
          }
        : {
            content: text,
            agentId: "builtin-asistan",
            providerId: chosen.providerId,
            model: chosen.model,
            workspaceDir,
          };

      let usedTool = false;
      await sendMessage(
        activeChatId,
        payload,
        (event) => {
          if (event.type === "delta") {
            setBubbles((prev) =>
              prev.map((b) =>
                b.id === assistantBubbleId ? { ...b, text: b.text + event.text } : b,
              ),
            );
          } else if (event.type === "tool_call") {
            usedTool = true;
            setBubbles((prev) => [
              ...prev,
              {
                id: `tc-${event.id}`,
                role: "tool",
                toolName: event.name,
                text: `Araç çağrısı: ${event.name}(${JSON.stringify(event.args)})`,
              },
            ]);
          } else if (event.type === "tool_result") {
            setBubbles((prev) =>
              prev.map((b) =>
                b.id === `tc-${event.id}`
                  ? { ...b, ok: event.ok, text: `${event.name} → ${event.output}` }
                  : b,
              ),
            );
          } else if (event.type === "approval_required") {
            setPendingApproval(event);
          } else if (event.type === "done" && event.message?.content) {
            setBubbles((prev) =>
              prev.map((b) =>
                b.id === assistantBubbleId ? { ...b, text: event.message.content } : b,
              ),
            );
          } else if (event.type === "error") {
            setError(event.message);
          }
        },
        controller.signal,
      );

      if (usedTool) {
        await refreshAll();
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        setError(err instanceof Error ? err.message : "Asistan yanıtı alınamadı.");
      }
    } finally {
      setChatBusy(false);
      setPendingApproval(null);
      abortRef.current = null;
    }
  }

  async function handleApproval(approved: boolean) {
    if (!pendingApproval) return;
    const id = pendingApproval.approvalId;
    setPendingApproval(null);
    await respondToApproval(id, approved).catch(() => undefined);
  }

  const openTodoCount = todos.filter((t) => t.status === "open").length;

  return (
    <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div>
        <h2 style={{ margin: 0 }}>Kişisel Asistan</h2>
        <p className="small muted" style={{ margin: "4px 0 0" }}>
          Notlar, yapılacaklar, tekrarlayan görevler, isteğe bağlı takvim ve bellek araçları.
          Asistan ajanı bu araçları sohbette doğrudan kullanabilir.
        </p>
      </div>

      {error && (
        <div
          className="small"
          style={{
            padding: "8px 12px",
            borderRadius: 8,
            background: "rgba(239, 68, 68, 0.14)",
            border: "1px solid rgba(239, 68, 68, 0.35)",
            color: "#fca5a5",
          }}
        >
          {error}
        </div>
      )}

      {/* Tab bar */}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {(
          [
            ["chat", "Asistan Sohbeti"],
            ["notes", `Notlar (${notes.length})`],
            ["todos", `Yapılacaklar (${openTodoCount})`],
            ["recurring", `Tekrarlayan (${recurring.length})`],
            ["calendar", `Takvim${calConnected ? ` (${calEvents.length})` : ""}`],
          ] as Array<[TabId, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={tab === id ? "studio-btn primary" : "studio-btn"}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* TAB: ASSISTANT CHAT */}
      {tab === "chat" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <label className="small muted">Model:</label>
            <select
              value={selectedModelKey}
              onChange={(e) => setSelectedModelKey(e.target.value)}
              style={{ minWidth: 240 }}
            >
              {modelOptions.length === 0 && <option value="">Model bulunamadı</option>}
              {providerModels.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label} (Araç destekli)
                </option>
              ))}
              {modelOptions
                .filter((m) => m.providerId.startsWith("cli:"))
                .map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label} (CLI)
                  </option>
                ))}
            </select>
            <button type="button" className="studio-btn" onClick={startNewChat}>
              Yeni Sohbet
            </button>
          </div>

          <div
            style={{
              minHeight: 260,
              maxHeight: 420,
              overflowY: "auto",
              padding: 12,
              borderRadius: 10,
              border: "1px solid var(--border, #2a2f3a)",
              background: "rgba(0,0,0,0.2)",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            {bubbles.length === 0 ? (
              <div className="small muted">
                Örnek istemler:
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                  <li>&ldquo;Proje sunumu Cuma 14:00&apos;te diye not kaydet ve sunum slaytlarını hazırla diye yapılacak ekle.&rdquo;</li>
                  <li>&ldquo;Yeni sohbet aç → Sunumla ilgili ne kaydetmiştim?&rdquo;</li>
                  <li>&ldquo;Yaklaşan takvim etkinliklerim neler?&rdquo;</li>
                </ul>
              </div>
            ) : (
              bubbles.map((b) => (
                <div
                  key={b.id}
                  style={{
                    alignSelf: b.role === "user" ? "flex-end" : "flex-start",
                    maxWidth: "88%",
                    padding: "8px 12px",
                    borderRadius: 10,
                    fontSize: b.role === "tool" ? 12 : 13,
                    whiteSpace: "pre-wrap",
                    background:
                      b.role === "user"
                        ? "rgba(59, 130, 246, 0.22)"
                        : b.role === "tool"
                          ? "rgba(16, 185, 129, 0.12)"
                          : "rgba(255, 255, 255, 0.05)",
                    border:
                      b.role === "tool"
                        ? "1px solid rgba(16, 185, 129, 0.35)"
                        : "1px solid rgba(255, 255, 255, 0.08)",
                  }}
                >
                  {b.role === "tool" ? (
                    <span>
                      <strong>[{b.toolName}]</strong> {b.text}
                    </span>
                  ) : (
                    b.text || (chatBusy ? "…" : "")
                  )}
                </div>
              ))
            )}
          </div>

          {pendingApproval && (
            <div
              style={{
                padding: 10,
                borderRadius: 8,
                border: "1px solid rgba(245, 158, 11, 0.45)",
                background: "rgba(245, 158, 11, 0.12)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 10,
              }}
            >
              <span className="small">Onay bekleniyor: {pendingApproval.summary}</span>
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" className="studio-btn primary" onClick={() => void handleApproval(true)}>
                  Onayla
                </button>
                <button type="button" className="studio-btn" onClick={() => void handleApproval(false)}>
                  Reddet
                </button>
              </div>
            </div>
          )}

          <form onSubmit={(e) => void handleSendChat(e)} style={{ display: "flex", gap: 8 }}>
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Asistana yazın (not kaydet, yapılacak ekle, hatırla, takvime bak)..."
              style={{ flex: 1 }}
              disabled={chatBusy}
            />
            <button type="submit" className="studio-btn primary" disabled={chatBusy || !chatInput.trim()}>
              {chatBusy ? "Yanıtlanıyor..." : "Gönder"}
            </button>
          </form>
        </div>
      )}

      {/* TAB: NOTES */}
      {tab === "notes" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <form onSubmit={(e) => void handleAddNote(e)} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                type="text"
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                placeholder="Not başlığı"
                style={{ flex: 1 }}
              />
              <input
                type="text"
                value={noteTags}
                onChange={(e) => setNoteTags(e.target.value)}
                placeholder="Etiketler (virgülle)"
                style={{ width: 200 }}
              />
            </div>
            <textarea
              rows={3}
              value={noteContent}
              onChange={(e) => setNoteContent(e.target.value)}
              placeholder="Not içeriği..."
            />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <input
                type="text"
                value={noteQuery}
                onChange={(e) => setNoteQuery(e.target.value)}
                placeholder="Notlarda ara..."
                style={{ width: 240 }}
              />
              <button type="submit" className="studio-btn primary">
                Not Kaydet
              </button>
            </div>
          </form>

          {notes.length === 0 ? (
            <p className="small muted">Henüz not yok.</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {notes.map((n) => (
                <div
                  key={n.id}
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    border: "1px solid var(--border, #2a2f3a)",
                    background: "rgba(255,255,255,0.03)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <strong>
                      {n.pinned ? "📌 " : ""}
                      {n.title}
                    </strong>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="studio-btn"
                        onClick={() => void updateAssistantNote(n.id, { pinned: !n.pinned }).then(refreshAll)}
                      >
                        {n.pinned ? "Sabitlemeyi Kaldır" : "Sabitle"}
                      </button>
                      <button
                        type="button"
                        className="studio-btn"
                        onClick={() => void deleteAssistantNote(n.id).then(refreshAll)}
                      >
                        Sil
                      </button>
                    </div>
                  </div>
                  <p className="small" style={{ margin: "6px 0 4px", whiteSpace: "pre-wrap" }}>
                    {n.content}
                  </p>
                  <div className="small muted">
                    {n.tags.length > 0 ? `#${n.tags.join(" #")} · ` : ""}
                    {n.updatedAt}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB: TODOS */}
      {tab === "todos" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <form onSubmit={(e) => void handleAddTodo(e)} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                type="text"
                value={todoTitle}
                onChange={(e) => setTodoTitle(e.target.value)}
                placeholder="Yapılacak görev..."
                style={{ flex: 1, minWidth: 220 }}
              />
              <select value={todoPriority} onChange={(e) => setTodoPriority(e.target.value as TodoPriority)}>
                <option value="low">Düşük</option>
                <option value="normal">Normal</option>
                <option value="high">Yüksek</option>
              </select>
              <input
                type="date"
                value={todoDueAt}
                onChange={(e) => setTodoDueAt(e.target.value)}
              />
              <button type="submit" className="studio-btn primary">
                Ekle
              </button>
            </div>
            <input
              type="text"
              value={todoNotes}
              onChange={(e) => setTodoNotes(e.target.value)}
              placeholder="İsteğe bağlı açıklama..."
            />
          </form>

          <div style={{ display: "flex", gap: 6 }}>
            {(["open", "done", "all"] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={todoFilter === f ? "studio-btn primary" : "studio-btn"}
                onClick={() => setTodoFilter(f)}
              >
                {f === "open" ? "Açık" : f === "done" ? "Tamamlanan" : "Tümü"}
              </button>
            ))}
          </div>

          {todos.length === 0 ? (
            <p className="small muted">Bu filtrede yapılacak yok.</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {todos.map((t) => (
                <div
                  key={t.id}
                  style={{
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: "1px solid var(--border, #2a2f3a)",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                    opacity: t.status === "done" ? 0.65 : 1,
                  }}
                >
                  <label style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={t.status === "done"}
                      onChange={() => void toggleAssistantTodo(t.id).then(refreshAll)}
                    />
                    <div>
                      <div style={{ textDecoration: t.status === "done" ? "line-through" : "none" }}>
                        {t.title}
                      </div>
                      <div className="small muted">
                        {PRIORITY_LABELS[t.priority]}
                        {t.dueAt ? ` · Son tarih: ${t.dueAt}` : ""}
                        {t.notes ? ` · ${t.notes}` : ""}
                      </div>
                    </div>
                  </label>
                  <button
                    type="button"
                    className="studio-btn"
                    onClick={() => void deleteAssistantTodo(t.id).then(refreshAll)}
                  >
                    Sil
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB: RECURRING TASKS */}
      {tab === "recurring" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <form onSubmit={(e) => void handleAddRecurring(e)} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                type="text"
                value={recTitle}
                onChange={(e) => setRecTitle(e.target.value)}
                placeholder="Tekrarlayan görev başlığı..."
                style={{ flex: 1, minWidth: 200 }}
              />
              <select value={recSchedule} onChange={(e) => setRecSchedule(e.target.value as RecurringSchedule)}>
                <option value="daily">Her gün</option>
                <option value="weekdays">Hafta içi</option>
                <option value="weekly">Haftalık</option>
                <option value="monthly">Aylık</option>
              </select>
              <input type="time" value={recTime} onChange={(e) => setRecTime(e.target.value)} />
              <button type="submit" className="studio-btn primary">
                Ekle
              </button>
            </div>
            <input
              type="text"
              value={recDesc}
              onChange={(e) => setRecDesc(e.target.value)}
              placeholder="İsteğe bağlı açıklama..."
            />
          </form>

          {recurring.length === 0 ? (
            <p className="small muted">Henüz tekrarlayan görev yok.</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {recurring.map((r) => (
                <div
                  key={r.id}
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    border: "1px solid var(--border, #2a2f3a)",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                  }}
                >
                  <div>
                    <strong>{r.title}</strong>{" "}
                    <span className="small muted">
                      ({SCHEDULE_LABELS[r.schedule]} · {r.timeOfDay})
                    </span>
                    {r.description && <div className="small">{r.description}</div>}
                    <div className="small muted">
                      Sonraki: {r.nextRunAt ? new Date(r.nextRunAt).toLocaleString("tr-TR") : "-"}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="studio-btn"
                      onClick={() => void runRecurringTaskNow(r.id).then(refreshAll)}
                    >
                      Şimdi Çalıştır
                    </button>
                    <button
                      type="button"
                      className="studio-btn"
                      onClick={() => void updateRecurringTask(r.id, { enabled: !r.enabled }).then(refreshAll)}
                    >
                      {r.enabled ? "Duraklat" : "Aktifleştir"}
                    </button>
                    <button
                      type="button"
                      className="studio-btn"
                      onClick={() => void deleteRecurringTask(r.id).then(refreshAll)}
                    >
                      Sil
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB: OPTIONAL CALENDAR */}
      {tab === "calendar" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="small muted">
            Takvim bağlantısı isteğe bağlıdır. ICS URL (Google / Outlook / iCloud), yerel <code>.ics</code> dosyası
            veya yerel takvim ekleyebilirsiniz. Bağlıysa asistan yaklaşan etkinlikleri okuyabilir.
          </div>

          <form onSubmit={(e) => void handleAddCalendarSource(e)} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              type="text"
              value={calName}
              onChange={(e) => setCalName(e.target.value)}
              placeholder="Takvim adı (örn. İş Takvimi)"
              style={{ width: 180 }}
            />
            <select value={calKind} onChange={(e) => setCalKind(e.target.value as CalendarSourceKind)}>
              <option value="ics_url">ICS URL</option>
              <option value="ics_file">Yerel .ics Dosyası</option>
              <option value="manual">Yerel Takvim</option>
            </select>
            {calKind !== "manual" && (
              <input
                type="text"
                value={calUri}
                onChange={(e) => setCalUri(e.target.value)}
                placeholder={calKind === "ics_url" ? "https://.../calendar.ics" : "C:\\Users\\...\\takvim.ics"}
                style={{ flex: 1, minWidth: 220 }}
              />
            )}
            <button type="submit" className="studio-btn primary">
              Takvim Bağla
            </button>
          </form>

          {calSources.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <strong className="small">Bağlı Takvimler</strong>
              {calSources.map((s) => (
                <div
                  key={s.id}
                  style={{
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: "1px solid var(--border, #2a2f3a)",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <div>
                    <strong>{s.name}</strong> <span className="small muted">({s.kind})</span>
                    {s.lastError && <div className="small" style={{ color: "#fca5a5" }}>Hata: {s.lastError}</div>}
                    {s.lastSyncedAt && <div className="small muted">Son eşitleme: {s.lastSyncedAt}</div>}
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    {s.kind !== "manual" && (
                      <button
                        type="button"
                        className="studio-btn"
                        onClick={() => void syncCalendarSource(s.id).then(refreshAll)}
                      >
                        Eşitle
                      </button>
                    )}
                    <button
                      type="button"
                      className="studio-btn"
                      onClick={() => void deleteCalendarSource(s.id).then(refreshAll)}
                    >
                      Kaldır
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Quick local event form */}
          <form onSubmit={(e) => void handleAddManualEvent(e)} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              type="text"
              value={evTitle}
              onChange={(e) => setEvTitle(e.target.value)}
              placeholder="Hızlı etkinlik ekle..."
              style={{ flex: 1, minWidth: 180 }}
            />
            <input type="datetime-local" value={evStart} onChange={(e) => setEvStart(e.target.value)} />
            <input
              type="text"
              value={evLocation}
              onChange={(e) => setEvLocation(e.target.value)}
              placeholder="Konum (isteğe bağlı)"
              style={{ width: 160 }}
            />
            <button type="submit" className="studio-btn">
              Etkinlik Ekle
            </button>
          </form>

          {/* Upcoming events */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <strong className="small">Yaklaşan Etkinlikler (14 gün)</strong>
            {!calConnected ? (
              <p className="small muted">Henüz takvim bağlı değil.</p>
            ) : calEvents.length === 0 ? (
              <p className="small muted">Önümüzdeki 14 gün içinde etkinlik yok.</p>
            ) : (
              calEvents.map((ev) => (
                <div
                  key={ev.id}
                  style={{
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: "1px solid var(--border, #2a2f3a)",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <div>
                    <strong>{ev.title}</strong>{" "}
                    <span className="small muted">[{ev.sourceName}]</span>
                    <div className="small muted">
                      {new Date(ev.startAt).toLocaleString("tr-TR")}
                      {ev.location ? ` · ${ev.location}` : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="studio-btn"
                    onClick={() => void deleteCalendarEvent(ev.id).then(refreshAll)}
                  >
                    Sil
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
