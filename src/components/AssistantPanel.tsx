import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshIcon } from "./ui";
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
  uploadAttachment,
  ATTACHMENT_ACCEPT,
  MAX_ATTACHMENT_BYTES,
  answerQuestion,
  cancelQuestion,
  type ApprovalRequest,
  type AssistantNote,
  type AssistantRecurringTask,
  type AssistantTodo,
  type CalendarEvent,
  type CalendarSource,
  type CalendarSourceKind,
  type ModelChoice,
  type PendingQuestion,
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
  images?: { src: string; name: string }[];
};

// Sunucudaki görsel doğrulamasıyla aynı sınırlar (server/src/attachments.ts).
const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_IMAGES_PER_MESSAGE = 4;

type PendingImage = {
  localId: string;
  file: File;
  previewUrl: string;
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

const CALENDAR_KIND_LABELS: Record<CalendarSourceKind, string> = {
  ics_url: "ICS URL",
  ics_file: "Yerel .ics",
  manual: "Yerel Takvim",
};

const CHAT_STARTER_PROMPTS = [
  "Proje sunumu Cuma 14:00'te diye not kaydet ve sunum slaytlarını hazırla diye yapılacak ekle.",
  "Açık yapılacaklarımı önceliğe göre özetle.",
  "Yaklaşan takvim etkinliklerim neler?",
];

function formatDateTime(raw: string | null | undefined): string {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString("tr-TR", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function AssistantPanel({ modelOptions, workspaceDir }: Props) {
  const [tab, setTab] = useState<TabId>("chat");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Notes state
  const [notes, setNotes] = useState<AssistantNote[]>([]);
  const [noteQuery, setNoteQuery] = useState("");
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteTitle, setNoteTitle] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [noteTags, setNoteTags] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  // Todos state
  const [todos, setTodos] = useState<AssistantTodo[]>([]);
  const [todoFilter, setTodoFilter] = useState<"all" | "open" | "done">("open");
  const [todoTitle, setTodoTitle] = useState("");
  const [todoNotes, setTodoNotes] = useState("");
  const [todoPriority, setTodoPriority] = useState<TodoPriority>("normal");
  const [todoDueAt, setTodoDueAt] = useState("");
  const [savingTodo, setSavingTodo] = useState(false);

  // Recurring state
  const [recurring, setRecurring] = useState<AssistantRecurringTask[]>([]);
  const [editingRecId, setEditingRecId] = useState<string | null>(null);
  const [recTitle, setRecTitle] = useState("");
  const [recDesc, setRecDesc] = useState("");
  const [recSchedule, setRecSchedule] = useState<RecurringSchedule>("daily");
  const [recTime, setRecTime] = useState("09:00");
  const [savingRec, setSavingRec] = useState(false);

  // Calendar state
  const [calSources, setCalSources] = useState<CalendarSource[]>([]);
  const [calEvents, setCalEvents] = useState<CalendarEvent[]>([]);
  const [calConnected, setCalConnected] = useState(false);
  const [calName, setCalName] = useState("");
  const [calKind, setCalKind] = useState<CalendarSourceKind>("ics_url");
  const [calUri, setCalUri] = useState("");
  const [syncingCalId, setSyncingCalId] = useState<string | null>(null);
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
  const [pendingQuestion, setPendingQuestion] = useState<PendingQuestion | null>(null);
  const [questionText, setQuestionText] = useState("");
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  const [chatDragOver, setChatDragOver] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!selectedModelKey && providerModels.length > 0) {
      setSelectedModelKey(providerModels[0].key);
    } else if (!selectedModelKey && modelOptions.length > 0) {
      setSelectedModelKey(modelOptions[0].key);
    }
  }, [modelOptions, providerModels, selectedModelKey]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3800);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [bubbles.length]);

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

  async function handleManualRefresh() {
    setRefreshing(true);
    setError(null);
    try {
      await refreshAll();
    } finally {
      setRefreshing(false);
    }
  }

  /* ---- Notes actions ---- */
  function resetNoteForm() {
    setEditingNoteId(null);
    setNoteTitle("");
    setNoteContent("");
    setNoteTags("");
  }

  function startEditNote(note: AssistantNote) {
    setEditingNoteId(note.id);
    setNoteTitle(note.title);
    setNoteContent(note.content);
    setNoteTags(note.tags.join(", "));
  }

  async function handleSaveNote(e: React.FormEvent) {
    e.preventDefault();
    if ((!noteContent.trim() && !noteTitle.trim()) || savingNote) return;
    setError(null);
    setSavingNote(true);
    try {
      if (editingNoteId) {
        await updateAssistantNote(editingNoteId, {
          title: noteTitle.trim() || "Başlıksız Not",
          content: noteContent.trim() || noteTitle.trim(),
          tags: noteTags,
        });
        setNotice("Not güncellendi.");
      } else {
        await createAssistantNote({
          title: noteTitle.trim() || undefined,
          content: noteContent.trim() || noteTitle.trim(),
          tags: noteTags,
        });
        setNotice("Not kaydedildi.");
      }
      resetNoteForm();
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Not kaydedilemedi.");
    } finally {
      setSavingNote(false);
    }
  }

  /* ---- Todos actions ---- */
  async function handleAddTodo(e: React.FormEvent) {
    e.preventDefault();
    if (!todoTitle.trim() || savingTodo) return;
    setError(null);
    setSavingTodo(true);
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
      setNotice("Yapılacak eklendi.");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Yapılacak eklenemedi.");
    } finally {
      setSavingTodo(false);
    }
  }

  /* ---- Recurring actions ---- */
  function resetRecForm() {
    setEditingRecId(null);
    setRecTitle("");
    setRecDesc("");
    setRecSchedule("daily");
    setRecTime("09:00");
  }

  function startEditRec(task: AssistantRecurringTask) {
    setEditingRecId(task.id);
    setRecTitle(task.title);
    setRecDesc(task.description);
    setRecSchedule(task.schedule);
    setRecTime(task.timeOfDay);
  }

  async function handleSaveRecurring(e: React.FormEvent) {
    e.preventDefault();
    if (!recTitle.trim() || savingRec) return;
    setError(null);
    setSavingRec(true);
    try {
      if (editingRecId) {
        await updateRecurringTask(editingRecId, {
          title: recTitle.trim(),
          description: recDesc.trim(),
          schedule: recSchedule,
          timeOfDay: recTime,
        });
        setNotice("Tekrarlayan görev güncellendi.");
      } else {
        await createRecurringTask({
          title: recTitle.trim(),
          description: recDesc.trim(),
          schedule: recSchedule,
          timeOfDay: recTime,
        });
        setNotice("Tekrarlayan görev eklendi.");
      }
      resetRecForm();
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Tekrarlayan görev kaydedilemedi.");
    } finally {
      setSavingRec(false);
    }
  }

  /* ---- Calendar actions ---- */
  async function handleAddCalendarSource(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await createCalendarSource({
        name: calName.trim() || (calKind === "manual" ? "Yerel Takvim" : "Takvim"),
        kind: calKind,
        sourceUri: calKind === "manual" ? "" : calUri.trim(),
      });
      setCalName("");
      setCalUri("");
      setNotice(`"${res.source.name}" bağlandı (${res.imported} etkinlik içe aktarıldı).`);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Takvim bağlanamadı.");
    }
  }

  async function handleSyncSource(id: string) {
    setSyncingCalId(id);
    setError(null);
    try {
      const res = await syncCalendarSource(id);
      setNotice(`"${res.source.name}" eşitlendi (${res.imported} etkinlik).`);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Takvim eşitlenemedi.");
    } finally {
      setSyncingCalId(null);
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
      setNotice("Etkinlik eklendi.");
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
    pendingImages.forEach((img) => URL.revokeObjectURL(img.previewUrl));
    setPendingImages([]);
  }

  function addImageFiles(files: FileList | File[]) {
    const candidates = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (candidates.length === 0) return;

    const accepted: PendingImage[] = [];
    for (const file of candidates) {
      if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
        setError(`${file.name}: yalnızca PNG, JPEG, WEBP veya GIF eklenebilir.`);
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setError(`${file.name} 8 MB sınırını aşıyor.`);
        continue;
      }
      accepted.push({
        localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        previewUrl: URL.createObjectURL(file),
      });
    }

    const room = Math.max(0, MAX_IMAGES_PER_MESSAGE - pendingImages.length);
    if (accepted.length > room) {
      setError(`Bir mesaja en fazla ${MAX_IMAGES_PER_MESSAGE} görsel eklenebilir.`);
      accepted.slice(room).forEach((img) => URL.revokeObjectURL(img.previewUrl));
    }
    const toAdd = accepted.slice(0, room);
    if (toAdd.length > 0) {
      setPendingImages((prev) => [...prev, ...toAdd]);
    }
  }

  function removePendingImage(localId: string) {
    pendingImages
      .filter((img) => img.localId === localId)
      .forEach((img) => URL.revokeObjectURL(img.previewUrl));
    setPendingImages((prev) => prev.filter((img) => img.localId !== localId));
  }

  function stopChat() {
    abortRef.current?.abort();
    setChatBusy(false);
    setPendingApproval(null);
  }

  async function handleSendChat(e: React.FormEvent) {
    e.preventDefault();
    const text = chatInput.trim();
    const images = pendingImages;
    if ((!text && images.length === 0) || chatBusy) return;

    const chosen = modelOptions.find((m) => m.key === selectedModelKey);
    if (!chosen) {
      setError(
        "Asistan sohbeti için önce bir model seçin (Sağlayıcılar panelinden Ollama veya API ekleyin).",
      );
      return;
    }

    setError(null);
    setChatInput("");
    setPendingImages([]);
    setChatBusy(true);

    const userBubbleId = `u-${Date.now()}`;
    const assistantBubbleId = `a-${Date.now()}`;
    setBubbles((prev) => [
      ...prev,
      {
        id: userBubbleId,
        role: "user",
        text,
        images: images.map((img) => ({ src: img.previewUrl, name: img.file.name })),
      },
      { id: assistantBubbleId, role: "assistant", text: "" },
    ]);

    try {
      let activeChatId = chatId;
      if (!activeChatId) {
        const created = await createChat();
        activeChatId = created.chat.id;
        setChatId(activeChatId);
      }

      // Görseller önce yüklenir; mesaj gönderildiğinde sunucu bunları mesaja bağlar.
      const attachmentIds: string[] = [];
      for (const image of images) {
        const uploaded = await uploadAttachment(activeChatId, image.file);
        attachmentIds.push(uploaded.id);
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
        attachmentIds.length > 0 ? { ...payload, attachmentIds } : payload,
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
          } else if (event.type === "question_required") {
            setQuestionText("");
            setPendingQuestion(event);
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
      setPendingQuestion(null);
      abortRef.current = null;
    }
  }

  async function handleApproval(approved: boolean) {
    if (!pendingApproval) return;
    const id = pendingApproval.approvalId;
    setPendingApproval(null);
    await respondToApproval(id, approved).catch(() => undefined);
  }

  async function handleQuestionAnswer(optionId?: string) {
    if (!pendingQuestion) return;
    const text = questionText.trim();
    if (!optionId && !text) return;
    const id = pendingQuestion.questionId;
    setPendingQuestion(null);
    setQuestionText("");
    try {
      await answerQuestion(id, optionId ? { optionId } : { text });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Yanıt gönderilemedi.");
    }
  }

  async function handleQuestionCancel() {
    if (!pendingQuestion) return;
    const id = pendingQuestion.questionId;
    setPendingQuestion(null);
    setQuestionText("");
    await cancelQuestion(id).catch(() => undefined);
  }

  const openTodoCount = todos.filter((t) => t.status === "open").length;

  return (
    <section className="ast-page">
      <div className="cli-page-head">
        <div className="cli-head-info">
          <div className="cli-head-title-row">
            <h2>Kişisel Asistan</h2>
            <span className="agents-count-pill">{notes.length} not</span>
            <span className="agents-count-pill">{openTodoCount} açık görev</span>
          </div>
          <p className="muted small">
            Notlar, yapılacaklar, tekrarlayan görevler ve isteğe bağlı takvim entegrasyonu. Asistan ajanı bu araçları sohbette doğrudan kullanabilir.
          </p>
        </div>
        <div className="cli-head-actions">
          <button
            type="button"
            className="studio-btn"
            disabled={refreshing}
            onClick={() => void handleManualRefresh()}
          >
            <RefreshIcon className={refreshing ? "ui-icon-spin" : undefined} />
            <span>{refreshing ? "Yenileniyor…" : "Yenile"}</span>
          </button>
        </div>
      </div>

      {/* Tab bar */}
      <div className="cli-filter-strip" role="tablist" aria-label="Asistan sekmeleri">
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
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? "cli-filter-pill active" : "cli-filter-pill"}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {notice && (
        <div className="agents-notice-banner" role="status">
          <span>✓ {notice}</span>
          <button type="button" className="icon-btn" onClick={() => setNotice(null)} title="Kapat">
            ×
          </button>
        </div>
      )}
      {error && (
        <div className="agents-error-banner" role="alert">
          <span>{error}</span>
          <button type="button" className="icon-btn" onClick={() => setError(null)} title="Kapat">
            ×
          </button>
        </div>
      )}

      {/* TAB: ASSISTANT CHAT */}
      {tab === "chat" && (
        <div
          className={`ast-chat-card${chatDragOver ? " drop-active" : ""}`}
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer.types).includes("Files")) {
              e.preventDefault();
              setChatDragOver(true);
            }
          }}
          onDragLeave={() => setChatDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setChatDragOver(false);
            if (!chatBusy) addImageFiles(e.dataTransfer.files);
          }}
        >
          <div className="ast-chat-toolbar">
            <div className="ast-model-picker">
              <label className="agent-field-label" htmlFor="ast-model-select">
                Model
              </label>
              <select
                id="ast-model-select"
                className="studio-select ast-model-select"
                value={selectedModelKey}
                onChange={(e) => setSelectedModelKey(e.target.value)}
                disabled={chatBusy}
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
            </div>
            <button type="button" className="studio-btn" onClick={startNewChat}>
              + Yeni Sohbet
            </button>
          </div>

          <div className="ast-chat-log">
            {bubbles.length === 0 ? (
              <div className="ast-chat-empty">
                <div className="agents-empty-title">Asistanla sohbete başlayın</div>
                <p className="muted small">
                  Not kaydetme, yapılacak ekleme veya takvim sorgulama için doğrudan yazabilir ya da aşağıdaki örneklerden birini seçebilirsiniz.
                </p>
                <div className="ast-starter-list">
                  {CHAT_STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="quick-prompt-chip"
                      onClick={() => setChatInput(prompt)}
                    >
                      ✦ {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              bubbles.map((b) => (
                <div key={b.id} className={`ast-bubble-row role-${b.role}`}>
                  <div className={`ast-bubble role-${b.role}`}>
                    {b.images && b.images.length > 0 && (
                      <div className="ast-bubble-images">
                        {b.images.map((img, index) => (
                          <img key={`${b.id}-${index}`} src={img.src} alt={img.name} className="ast-bubble-image" />
                        ))}
                      </div>
                    )}
                    {b.role === "tool" ? (
                      <span>
                        <strong>[{b.toolName}]</strong> {b.text}
                      </span>
                    ) : (
                      b.text || (b.role === "assistant" && chatBusy ? "Yanıt üretiliyor…" : "")
                    )}
                  </div>
                </div>
              ))
            )}
            <div ref={chatEndRef} />
          </div>

          {pendingQuestion && (
            <div className="ast-question-card" role="group" aria-label="Asistanın sorusu">
              <div className="ast-question-head">
                <strong>{pendingQuestion.agentName} soruyor:</strong>
              </div>
              <div className="ast-question-text">{pendingQuestion.question}</div>
              {pendingQuestion.options.length > 0 && (
                <div className="ast-question-options">
                  {pendingQuestion.options.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      className="studio-btn ast-question-option"
                      title={option.description ?? option.label}
                      onClick={() => void handleQuestionAnswer(option.id)}
                    >
                      <span className="ast-question-option-label">{option.label}</span>
                      {option.description && (
                        <span className="ast-question-option-desc">{option.description}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
              {pendingQuestion.allowFreeText && (
                <div className="ast-question-free">
                  <input
                    type="text"
                    value={questionText}
                    placeholder={
                      pendingQuestion.options.length > 0
                        ? "Ya da kendi yanıtınızı yazın…"
                        : "Yanıtınızı yazın…"
                    }
                    onChange={(e) => setQuestionText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void handleQuestionAnswer();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="studio-btn primary notif-action-btn"
                    disabled={!questionText.trim()}
                    onClick={() => void handleQuestionAnswer()}
                  >
                    Gönder
                  </button>
                </div>
              )}
              <div className="notif-approval-actions">
                <button
                  type="button"
                  className="studio-btn danger-btn notif-action-btn"
                  onClick={() => void handleQuestionCancel()}
                >
                  İptal et
                </button>
              </div>
            </div>
          )}

          {pendingApproval && (
            <div className="notif-approval-card">
              <div className="notif-approval-summary">
                <strong>Onay bekleniyor:</strong> {pendingApproval.summary}
              </div>
              <div className="notif-approval-actions">
                <button
                  type="button"
                  className="studio-btn primary notif-action-btn"
                  onClick={() => void handleApproval(true)}
                >
                  Onayla
                </button>
                <button
                  type="button"
                  className="studio-btn danger-btn notif-action-btn"
                  onClick={() => void handleApproval(false)}
                >
                  Reddet
                </button>
              </div>
            </div>
          )}

          {pendingImages.length > 0 && (
            <div className="ast-pending-images">
              {pendingImages.map((img) => (
                <div key={img.localId} className="ast-pending-chip">
                  <img src={img.previewUrl} alt={img.file.name} />
                  <span className="ast-pending-name" title={img.file.name}>
                    {img.file.name}
                  </span>
                  <button
                    type="button"
                    className="ast-pending-remove"
                    aria-label={`${img.file.name} görselini kaldır`}
                    onClick={() => removePendingImage(img.localId)}
                    disabled={chatBusy}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          <form className="ast-chat-composer" onSubmit={(e) => void handleSendChat(e)}>
            <input
              ref={fileInputRef}
              type="file"
              accept={ATTACHMENT_ACCEPT}
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) addImageFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="studio-btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={chatBusy || pendingImages.length >= MAX_IMAGES_PER_MESSAGE}
              title="PNG, JPEG, WEBP veya GIF ekle (en fazla 4 görsel, görsel başına 8 MB)"
            >
              Görsel ekle
            </button>
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
                if (files.length > 0) {
                  e.preventDefault();
                  addImageFiles(files);
                }
              }}
              placeholder="Asistana yazın veya görsel yapıştırın (not kaydet, yapılacak ekle, takvime bak)..."
              disabled={chatBusy}
            />
            {chatBusy ? (
              <button type="button" className="studio-btn danger-btn" onClick={stopChat}>
                ■ Durdur
              </button>
            ) : (
              <button
                type="submit"
                className="studio-btn primary"
                disabled={!chatInput.trim() && pendingImages.length === 0}
              >
                Gönder
              </button>
            )}
          </form>
        </div>
      )}

      {/* TAB: NOTES */}
      {tab === "notes" && (
        <div className="ast-section-stack">
          <form className="ast-form-card" onSubmit={(e) => void handleSaveNote(e)}>
            <div className="wf-section-head">
              <h3>{editingNoteId ? "Notu Düzenle" : "Yeni Not"}</h3>
              {editingNoteId && (
                <button type="button" className="studio-btn wf-mini-btn" onClick={resetNoteForm}>
                  İptal
                </button>
              )}
            </div>
            <div className="agent-form-grid">
              <label className="agent-field">
                <span className="agent-field-label">Başlık</span>
                <input
                  type="text"
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="Not başlığı"
                />
              </label>
              <label className="agent-field">
                <span className="agent-field-label">Etiketler (virgülle)</span>
                <input
                  type="text"
                  value={noteTags}
                  onChange={(e) => setNoteTags(e.target.value)}
                  placeholder="sunum, mimari, önemli"
                />
              </label>
            </div>
            <label className="agent-field">
              <span className="agent-field-label">İçerik</span>
              <textarea
                rows={3}
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder="Not içeriğini yazın..."
              />
            </label>
            <div className="ast-form-foot">
              <button
                type="submit"
                className="studio-btn primary"
                disabled={savingNote || (!noteTitle.trim() && !noteContent.trim())}
              >
                {savingNote
                  ? "Kaydediliyor…"
                  : editingNoteId
                    ? "Notu Güncelle"
                    : "Not Kaydet"}
              </button>
            </div>
          </form>

          <div className="ast-list-bar">
            <h3>Kayıtlı Notlar ({notes.length})</h3>
            <div className="agents-search-wrap">
              <input
                type="text"
                className="agents-search-input"
                value={noteQuery}
                onChange={(e) => setNoteQuery(e.target.value)}
                placeholder="Notlarda ara..."
              />
              {noteQuery && (
                <button
                  type="button"
                  className="task-search-clear"
                  title="Aramayı temizle"
                  onClick={() => setNoteQuery("")}
                >
                  ×
                </button>
              )}
            </div>
          </div>

          {notes.length === 0 ? (
            <div className="agents-empty-state">
              <div className="agents-empty-title">Henüz not yok</div>
              <p className="muted small">
                Yukarıdaki formdan veya Asistan Sohbeti üzerinden hızlıca not ekleyebilirsiniz.
              </p>
            </div>
          ) : (
            <div className="ast-notes-grid">
              {notes.map((n) => (
                <article
                  key={n.id}
                  className={n.pinned ? "ast-note-card pinned" : "ast-note-card"}
                >
                  <div className="ast-note-head">
                    <strong className="ast-note-title">
                      {n.pinned ? "📌 " : ""}
                      {n.title}
                    </strong>
                    <span className="small muted">{formatDateTime(n.updatedAt)}</span>
                  </div>
                  <p className="ast-note-body">{n.content}</p>
                  {n.tags.length > 0 && (
                    <div className="ast-tag-list">
                      {n.tags.map((tag) => (
                        <span key={tag} className="agent-tool-chip">
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="ast-card-actions">
                    <button
                      type="button"
                      className="studio-btn wf-mini-btn"
                      onClick={() =>
                        void updateAssistantNote(n.id, { pinned: !n.pinned }).then(refreshAll)
                      }
                    >
                      {n.pinned ? "Sabitlemeyi Kaldır" : "Sabitle"}
                    </button>
                    <button
                      type="button"
                      className="studio-btn wf-mini-btn"
                      onClick={() => startEditNote(n)}
                    >
                      Düzenle
                    </button>
                    <button
                      type="button"
                      className="studio-btn danger-btn wf-mini-btn agent-delete-btn"
                      onClick={() => void deleteAssistantNote(n.id).then(refreshAll)}
                    >
                      Sil
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB: TODOS */}
      {tab === "todos" && (
        <div className="ast-section-stack">
          <form className="ast-form-card" onSubmit={(e) => void handleAddTodo(e)}>
            <h3>Yeni Yapılacak</h3>
            <div className="ast-todo-form-row">
              <label className="agent-field ast-flex-grow">
                <span className="agent-field-label">Görev *</span>
                <input
                  type="text"
                  value={todoTitle}
                  onChange={(e) => setTodoTitle(e.target.value)}
                  placeholder="Yapılacak görev..."
                />
              </label>
              <label className="agent-field ast-compact-field">
                <span className="agent-field-label">Öncelik</span>
                <select
                  value={todoPriority}
                  onChange={(e) => setTodoPriority(e.target.value as TodoPriority)}
                >
                  <option value="low">Düşük</option>
                  <option value="normal">Normal</option>
                  <option value="high">Yüksek</option>
                </select>
              </label>
              <label className="agent-field ast-compact-field">
                <span className="agent-field-label">Son Tarih</span>
                <input
                  type="date"
                  value={todoDueAt}
                  onChange={(e) => setTodoDueAt(e.target.value)}
                />
              </label>
            </div>
            <label className="agent-field">
              <span className="agent-field-label">Açıklama (isteğe bağlı)</span>
              <input
                type="text"
                value={todoNotes}
                onChange={(e) => setTodoNotes(e.target.value)}
                placeholder="Ek detay veya not..."
              />
            </label>
            <div className="ast-form-foot">
              <button
                type="submit"
                className="studio-btn primary"
                disabled={savingTodo || !todoTitle.trim()}
              >
                {savingTodo ? "Ekleniyor…" : "+ Yapılacak Ekle"}
              </button>
            </div>
          </form>

          <div className="ast-list-bar">
            <div className="cli-filter-strip">
              {(["open", "done", "all"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={todoFilter === f ? "cli-filter-pill active" : "cli-filter-pill"}
                  onClick={() => setTodoFilter(f)}
                >
                  {f === "open" ? "Açık" : f === "done" ? "Tamamlanan" : "Tümü"}
                </button>
              ))}
            </div>
            <span className="small muted">{todos.length} kayıt</span>
          </div>

          {todos.length === 0 ? (
            <div className="agents-empty-state">
              <div className="agents-empty-title">Bu filtrede yapılacak görev yok</div>
              <p className="muted small">Yeni bir görev ekleyebilir veya diğer filtreleri kontrol edebilirsiniz.</p>
            </div>
          ) : (
            <div className="ast-list-stack">
              {todos.map((t) => (
                <div
                  key={t.id}
                  className={t.status === "done" ? "ast-todo-card is-done" : "ast-todo-card"}
                >
                  <label className="ast-todo-check-label">
                    <input
                      type="checkbox"
                      checked={t.status === "done"}
                      onChange={() => void toggleAssistantTodo(t.id).then(refreshAll)}
                    />
                    <div className="ast-todo-content">
                      <div className="ast-todo-title-row">
                        <span className="ast-todo-title">{t.title}</span>
                        <span className={`ast-priority-pill priority-${t.priority}`}>
                          {PRIORITY_LABELS[t.priority]}
                        </span>
                        {t.dueAt && <span className="agent-badge">📅 {t.dueAt}</span>}
                      </div>
                      {t.notes && <div className="small muted">{t.notes}</div>}
                    </div>
                  </label>
                  <button
                    type="button"
                    className="studio-btn danger-btn wf-mini-btn"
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
        <div className="ast-section-stack">
          <form className="ast-form-card" onSubmit={(e) => void handleSaveRecurring(e)}>
            <div className="wf-section-head">
              <h3>{editingRecId ? "Tekrarlayan Görevi Düzenle" : "Yeni Tekrarlayan Görev"}</h3>
              {editingRecId && (
                <button type="button" className="studio-btn wf-mini-btn" onClick={resetRecForm}>
                  İptal
                </button>
              )}
            </div>
            <div className="ast-todo-form-row">
              <label className="agent-field ast-flex-grow">
                <span className="agent-field-label">Başlık *</span>
                <input
                  type="text"
                  value={recTitle}
                  onChange={(e) => setRecTitle(e.target.value)}
                  placeholder="Tekrarlayan görev başlığı..."
                />
              </label>
              <label className="agent-field ast-compact-field">
                <span className="agent-field-label">Periyot</span>
                <select
                  value={recSchedule}
                  onChange={(e) => setRecSchedule(e.target.value as RecurringSchedule)}
                >
                  <option value="daily">Her gün</option>
                  <option value="weekdays">Hafta içi</option>
                  <option value="weekly">Haftalık</option>
                  <option value="monthly">Aylık</option>
                </select>
              </label>
              <label className="agent-field ast-time-field">
                <span className="agent-field-label">Saat</span>
                <input type="time" value={recTime} onChange={(e) => setRecTime(e.target.value)} />
              </label>
            </div>
            <label className="agent-field">
              <span className="agent-field-label">Açıklama (isteğe bağlı)</span>
              <input
                type="text"
                value={recDesc}
                onChange={(e) => setRecDesc(e.target.value)}
                placeholder="Her tetiklendiğinde hatırlatılacak detay..."
              />
            </label>
            <div className="ast-form-foot">
              <button
                type="submit"
                className="studio-btn primary"
                disabled={savingRec || !recTitle.trim()}
              >
                {savingRec
                  ? "Kaydediliyor…"
                  : editingRecId
                    ? "Görevi Güncelle"
                    : "+ Tekrarlayan Görev Ekle"}
              </button>
            </div>
          </form>

          {recurring.length === 0 ? (
            <div className="agents-empty-state">
              <div className="agents-empty-title">Henüz tekrarlayan görev yok</div>
              <p className="muted small">
                Günlük, hafta içi, haftalık veya aylık otomatik hatırlatma ve yapılacaklar tanımlayabilirsiniz.
              </p>
            </div>
          ) : (
            <div className="ast-list-stack">
              {recurring.map((r) => (
                <div
                  key={r.id}
                  className={r.enabled ? "ast-rec-card" : "ast-rec-card paused"}
                >
                  <div className="ast-rec-main">
                    <div className="cli-card-title-row">
                      <strong>{r.title}</strong>
                      <span className={`status-pill ${r.enabled ? "ready" : "missing"}`}>
                        {r.enabled ? "Aktif" : "Duraklatıldı"}
                      </span>
                      <span className="agent-badge">
                        {SCHEDULE_LABELS[r.schedule]} · {r.timeOfDay}
                      </span>
                    </div>
                    {r.description && <div className="small muted">{r.description}</div>}
                    <div className="small muted">
                      Sonraki çalışma: {formatDateTime(r.nextRunAt)}
                    </div>
                  </div>
                  <div className="wf-step-controls">
                    <button
                      type="button"
                      className="studio-btn wf-mini-btn"
                      onClick={() =>
                        void runRecurringTaskNow(r.id).then(() => {
                          setNotice(`"${r.title}" çalıştırıldı ve yapılacaklara eklendi.`);
                          return refreshAll();
                        })
                      }
                    >
                      ▶ Şimdi Çalıştır
                    </button>
                    <button
                      type="button"
                      className="studio-btn wf-mini-btn"
                      onClick={() => startEditRec(r)}
                    >
                      Düzenle
                    </button>
                    <button
                      type="button"
                      className="studio-btn wf-mini-btn"
                      onClick={() =>
                        void updateRecurringTask(r.id, { enabled: !r.enabled }).then(refreshAll)
                      }
                    >
                      {r.enabled ? "Duraklat" : "Aktifleştir"}
                    </button>
                    <button
                      type="button"
                      className="studio-btn danger-btn wf-mini-btn"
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
        <div className="ast-calendar-grid">
          <div className="ast-section-stack">
            <form className="ast-form-card" onSubmit={(e) => void handleAddCalendarSource(e)}>
              <h3>Takvim Kaynağı Bağla</h3>
              <p className="muted small">
                ICS URL (Google / Outlook / iCloud), yerel <code>.ics</code> dosyası veya yerel takvim ekleyebilirsiniz.
              </p>
              <div className="agent-form-grid">
                <label className="agent-field">
                  <span className="agent-field-label">Takvim Adı</span>
                  <input
                    type="text"
                    value={calName}
                    onChange={(e) => setCalName(e.target.value)}
                    placeholder="Örn. İş Takvimi"
                  />
                </label>
                <label className="agent-field">
                  <span className="agent-field-label">Kaynak Türü</span>
                  <select
                    value={calKind}
                    onChange={(e) => setCalKind(e.target.value as CalendarSourceKind)}
                  >
                    <option value="ics_url">ICS URL</option>
                    <option value="ics_file">Yerel .ics Dosyası</option>
                    <option value="manual">Yerel Takvim</option>
                  </select>
                </label>
              </div>
              {calKind !== "manual" && (
                <label className="agent-field">
                  <span className="agent-field-label">
                    {calKind === "ics_url" ? "ICS URL" : "Dosya Yolu"}
                  </span>
                  <input
                    type="text"
                    value={calUri}
                    onChange={(e) => setCalUri(e.target.value)}
                    placeholder={
                      calKind === "ics_url"
                        ? "https://.../calendar.ics"
                        : "C:\\Users\\...\\takvim.ics"
                    }
                  />
                </label>
              )}
              <div className="ast-form-foot">
                <button type="submit" className="studio-btn primary">
                  Takvim Bağla
                </button>
              </div>
            </form>

            <div className="ast-form-card">
              <h3>Bağlı Takvimler ({calSources.length})</h3>
              {calSources.length === 0 ? (
                <p className="muted small">Henüz bağlı takvim kaynağı yok.</p>
              ) : (
                <div className="ast-list-stack">
                  {calSources.map((s) => (
                    <div key={s.id} className="ast-cal-item">
                      <div className="ast-rec-main">
                        <div className="cli-card-title-row">
                          <strong>{s.name}</strong>
                          <span className="agent-badge">{CALENDAR_KIND_LABELS[s.kind]}</span>
                        </div>
                        {s.lastError && <div className="error small">Hata: {s.lastError}</div>}
                        {s.lastSyncedAt && (
                          <div className="small muted">
                            Son eşitleme: {formatDateTime(s.lastSyncedAt)}
                          </div>
                        )}
                      </div>
                      <div className="wf-step-controls">
                        {s.kind !== "manual" && (
                          <button
                            type="button"
                            className="studio-btn wf-mini-btn"
                            disabled={syncingCalId === s.id}
                            onClick={() => void handleSyncSource(s.id)}
                          >
                            <RefreshIcon size={13} className={syncingCalId === s.id ? "ui-icon-spin" : undefined} />
                            <span>{syncingCalId === s.id ? "Eşitleniyor…" : "Eşitle"}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="studio-btn danger-btn wf-mini-btn"
                          onClick={() => void deleteCalendarSource(s.id).then(refreshAll)}
                        >
                          Kaldır
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="ast-section-stack">
            <form className="ast-form-card" onSubmit={(e) => void handleAddManualEvent(e)}>
              <h3>Hızlı Etkinlik Ekle</h3>
              <label className="agent-field">
                <span className="agent-field-label">Etkinlik Başlığı *</span>
                <input
                  type="text"
                  value={evTitle}
                  onChange={(e) => setEvTitle(e.target.value)}
                  placeholder="Örn. Sprint Planlama"
                />
              </label>
              <div className="agent-form-grid">
                <label className="agent-field">
                  <span className="agent-field-label">Başlangıç *</span>
                  <input
                    type="datetime-local"
                    value={evStart}
                    onChange={(e) => setEvStart(e.target.value)}
                  />
                </label>
                <label className="agent-field">
                  <span className="agent-field-label">Konum (isteğe bağlı)</span>
                  <input
                    type="text"
                    value={evLocation}
                    onChange={(e) => setEvLocation(e.target.value)}
                    placeholder="Toplantı odası / link"
                  />
                </label>
              </div>
              <div className="ast-form-foot">
                <button
                  type="submit"
                  className="studio-btn primary"
                  disabled={!evTitle.trim() || !evStart}
                >
                  + Etkinlik Ekle
                </button>
              </div>
            </form>

            <div className="ast-form-card">
              <h3>Yaklaşan Etkinlikler (14 gün)</h3>
              {!calConnected ? (
                <p className="muted small">Henüz takvim bağlı değil.</p>
              ) : calEvents.length === 0 ? (
                <p className="muted small">Önümüzdeki 14 gün içinde etkinlik yok.</p>
              ) : (
                <div className="ast-list-stack">
                  {calEvents.map((ev) => (
                    <div key={ev.id} className="ast-cal-item">
                      <div className="ast-rec-main">
                        <div className="cli-card-title-row">
                          <strong>{ev.title}</strong>
                          <span className="agent-badge">{ev.sourceName}</span>
                        </div>
                        <div className="small muted">
                          {formatDateTime(ev.startAt)}
                          {ev.location ? ` · ${ev.location}` : ""}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="studio-btn danger-btn wf-mini-btn"
                        onClick={() => void deleteCalendarEvent(ev.id).then(refreshAll)}
                      >
                        Sil
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
