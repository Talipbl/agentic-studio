import { useCallback, useEffect, useMemo, useState } from "react";
import {
  fetchHooks,
  fetchProjects,
  saveHooks,
  testHook,
  type HookDefinition,
  type HookEventName,
  type HookScope,
  type HooksOverviewResponse,
  type HookTestResult,
  type Project,
} from "../api";

const EVENT_META: Record<HookEventName, { label: string; description: string }> = {
  beforeSubmitPrompt: {
    label: "Prompt Gönderilmeden Önce",
    description: "Kullanıcı mesajı veya görev metni modele gitmeden önce çalışır.",
  },
  preToolUse: {
    label: "Araç Çalışmadan Önce",
    description: "read_file, write_file, run_terminal gibi yerleşik araçlardan önce çalışır.",
  },
  postToolUse: {
    label: "Araç Başarılı Olduktan Sonra",
    description: "Araç başarıyla tamamlandıktan sonra ek bağlam ekleyebilir.",
  },
  postToolUseFailure: {
    label: "Araç Hata Verdiğinde",
    description: "Bir araç hata ile sonuçlandığında çalışır.",
  },
  beforeShellExecution: {
    label: "Terminal Komutu Öncesi",
    description: "run_terminal komutu çalışmadan önce komutu engeller veya onay ister.",
  },
  afterShellExecution: {
    label: "Terminal Komutu Sonrası",
    description: "run_terminal komutu tamamlandıktan sonra çıktıyı gözlemler.",
  },
  beforeReadFile: {
    label: "Dosya Okuma Öncesi",
    description: "read_file çalışmadan önce dosya erişimini kontrol eder.",
  },
  afterFileEdit: {
    label: "Dosya Düzenleme Sonrası",
    description: "write_file başarıyla dosya yazdıktan sonra çalışır.",
  },
  beforeCliRun: {
    label: "CLI Aracı Başlamadan Önce",
    description: "Cursor, Codex, Claude veya Antigravity CLI başlamadan önce çalışır.",
  },
  afterCliRun: {
    label: "CLI Aracı Bittikten Sonra",
    description: "CLI çalıştırması tamamlandıktan sonra çalışır.",
  },
  subagentStart: {
    label: "Alt Ajan Başlarken",
    description: "Orkestratör yeni bir alt ajan doğurmadan önce çalışır.",
  },
  subagentStop: {
    label: "Alt Ajan Bittiğinde",
    description: "Orkestratör alt ajanı tamamlandığında çalışır.",
  },
  stop: {
    label: "Görev / Sohbet Bittiğinde",
    description: "Sohbet turu, iş akışı veya orkestrasyon tamamlandığında çalışır.",
  },
};

const PERMISSION_BADGE: Record<HookTestResult["permission"], { label: string; color: string }> = {
  allow: { label: "İzin Verildi (allow)", color: "#34d399" },
  ask: { label: "Onay İstendi (ask)", color: "#fbbf24" },
  deny: { label: "Engellendi (deny)", color: "#f87171" },
};

const INPUT_STYLE: React.CSSProperties = {
  padding: "7px 10px",
  borderRadius: 6,
  border: "1px solid var(--border, #2a2f3a)",
  background: "var(--surface-2, #161922)",
  color: "inherit",
  fontSize: 13,
};

type Props = {
  workspaceDir: string;
};

type FlatHookRow = {
  event: HookEventName;
  index: number;
  hook: HookDefinition;
};

function countHooks(map?: Partial<Record<HookEventName, HookDefinition[]>>): number {
  if (!map) return 0;
  return Object.values(map).reduce((sum, list) => sum + (list?.length ?? 0), 0);
}

function normPath(p: string | null | undefined): string {
  return (p ?? "").trim().replace(/[\\/]+$/, "").toLowerCase();
}

export function HooksPanel({ workspaceDir }: Props) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [overview, setOverview] = useState<HooksOverviewResponse | null>(null);
  const [scope, setScope] = useState<HookScope>("project");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Add / edit form state
  const [editing, setEditing] = useState<{ event: HookEventName; index: number } | null>(null);
  const [formEvent, setFormEvent] = useState<HookEventName>("preToolUse");
  const [formCommand, setFormCommand] = useState("");
  const [formMatcher, setFormMatcher] = useState("");
  const [formTimeout, setFormTimeout] = useState("10");
  const [formFailClosed, setFormFailClosed] = useState(false);

  // Test state
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ key: string; result: HookTestResult } | null>(null);

  const projectsWithWorkspace = useMemo(
    () => projects.filter((p) => Boolean(p.workspaceDir && p.workspaceDir.trim())),
    [projects],
  );

  const selectedProject = useMemo(
    () => projectsWithWorkspace.find((p) => p.id === selectedProjectId) ?? null,
    [projectsWithWorkspace, selectedProjectId],
  );

  const effectiveWorkspaceDir = selectedProject?.workspaceDir?.trim() || "";

  const loadProjectsAndHooks = useCallback(async () => {
    try {
      const projRes = await fetchProjects();
      const list = projRes.projects ?? [];
      setProjects(list);

      const withWs = list.filter((p) => Boolean(p.workspaceDir && p.workspaceDir.trim()));
      setSelectedProjectId((current) => {
        if (current && withWs.some((p) => p.id === current)) {
          return current;
        }
        const matchCurrentWs = withWs.find(
          (p) => normPath(p.workspaceDir) === normPath(workspaceDir),
        );
        return matchCurrentWs?.id ?? withWs[0]?.id ?? "";
      });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Projeler yüklenemedi.");
    }
  }, [workspaceDir]);

  useEffect(() => {
    void loadProjectsAndHooks();
  }, [loadProjectsAndHooks]);

  const refreshHooks = useCallback(async () => {
    try {
      const data = await fetchHooks(effectiveWorkspaceDir || undefined);
      setOverview(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Hook yapılandırması alınamadı.");
    }
  }, [effectiveWorkspaceDir]);

  useEffect(() => {
    void refreshHooks();
  }, [refreshHooks]);

  const projectCount = countHooks(overview?.projectHooks);
  const userCount = countHooks(overview?.userHooks);

  const activeMap: Partial<Record<HookEventName, HookDefinition[]>> =
    scope === "project" ? overview?.projectHooks ?? {} : overview?.userHooks ?? {};

  const flatRows: FlatHookRow[] = [];
  for (const [ev, list] of Object.entries(activeMap) as Array<
    [HookEventName, HookDefinition[] | undefined]
  >) {
    if (!list) continue;
    list.forEach((hook, index) => {
      flatRows.push({ event: ev, index, hook });
    });
  }

  function resetForm() {
    setEditing(null);
    setFormEvent("preToolUse");
    setFormCommand("");
    setFormMatcher("");
    setFormTimeout("10");
    setFormFailClosed(false);
  }

  function startEdit(row: FlatHookRow) {
    setEditing({ event: row.event, index: row.index });
    setFormEvent(row.event);
    setFormCommand(row.hook.command);
    setFormMatcher(row.hook.matcher ?? "");
    setFormTimeout(String(row.hook.timeout ?? 10));
    setFormFailClosed(row.hook.failClosed === true);
  }

  async function persistMap(nextMap: Partial<Record<HookEventName, HookDefinition[]>>) {
    if (scope === "project" && !selectedProject) {
      setError("Proje hook'u kaydetmek için önce bir proje seçin.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await saveHooks({
        scope,
        workspaceDir: scope === "project" ? effectiveWorkspaceDir : undefined,
        hooks: nextMap,
      });
      setOverview(updated);
      resetForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Hook kaydedilemedi.");
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cmd = formCommand.trim();
    if (!cmd) {
      setError("Komut alanı boş olamaz.");
      return;
    }
    if (formMatcher.trim()) {
      try {
        void new RegExp(formMatcher.trim());
      } catch {
        setError("Geçersiz filtre ifadesi. Geçerli bir düzenli ifade girin.");
        return;
      }
    }
    const timeoutNum = Number(formTimeout);
    const entry: HookDefinition = {
      command: cmd,
      ...(formMatcher.trim() ? { matcher: formMatcher.trim() } : {}),
      ...(Number.isFinite(timeoutNum) && timeoutNum > 0 ? { timeout: timeoutNum } : {}),
      ...(formFailClosed ? { failClosed: true } : {}),
    };

    const nextMap: Partial<Record<HookEventName, HookDefinition[]>> = {};
    for (const [ev, list] of Object.entries(activeMap) as Array<
      [HookEventName, HookDefinition[] | undefined]
    >) {
      if (list) nextMap[ev] = [...list];
    }

    if (editing) {
      const oldList = nextMap[editing.event] ?? [];
      oldList.splice(editing.index, 1);
      if (oldList.length === 0) {
        delete nextMap[editing.event];
      } else {
        nextMap[editing.event] = oldList;
      }
    }

    const targetList = nextMap[formEvent] ?? [];
    targetList.push(entry);
    nextMap[formEvent] = targetList;

    await persistMap(nextMap);
  }

  async function handleDelete(row: FlatHookRow) {
    const nextMap: Partial<Record<HookEventName, HookDefinition[]>> = {};
    for (const [ev, list] of Object.entries(activeMap) as Array<
      [HookEventName, HookDefinition[] | undefined]
    >) {
      if (list) nextMap[ev] = [...list];
    }
    const list = nextMap[row.event] ?? [];
    list.splice(row.index, 1);
    if (list.length === 0) {
      delete nextMap[row.event];
    } else {
      nextMap[row.event] = list;
    }
    await persistMap(nextMap);
  }

  async function handleTest(row: FlatHookRow) {
    const key = `${row.event}:${row.index}`;
    setTestingKey(key);
    setTestResult(null);
    setError(null);
    try {
      const samplePayload: Record<string, unknown> =
        row.event === "beforeSubmitPrompt"
          ? { prompt: "Örnek test mesajı", source: "chat" }
          : row.event === "beforeShellExecution" || row.event === "afterShellExecution"
            ? {
                tool_name: "run_terminal",
                command: "curl https://example.com",
                tool_input: { command: "curl https://example.com" },
              }
            : row.event === "beforeCliRun" || row.event === "afterCliRun"
              ? { cli_tool_id: "cursor", prompt: "Örnek CLI testi" }
              : { tool_name: "write_file", tool_input: { path: ".env", content: "SECRET=1" } };

      if (scope === "project" && !selectedProject) {
        setError("Proje hook'unu test etmek için önce bir proje seçin.");
        return;
      }
      const res = await testHook({
        scope,
        workspaceDir: scope === "project" ? effectiveWorkspaceDir : undefined,
        event: row.event,
        hook: row.hook,
        payload: samplePayload,
      });
      setTestResult({ key, result: res.result });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Hook testi çalıştırılamadı.");
    } finally {
      setTestingKey(null);
    }
  }

  const activeFilePath =
    scope === "project"
      ? selectedProject
        ? overview?.projectPath
        : ""
      : overview?.userPath;
  const activeFileExists =
    scope === "project" ? Boolean(selectedProject && overview?.projectExists) : overview?.userExists;

  return (
    <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
        <div>
          <h2 style={{ margin: 0 }}>Hook Yönetimi</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>
            Ajanların dosya, terminal, CLI ve orkestrasyon işlemlerine otomatik kurallar ve denetimler ekleyin.
          </p>
        </div>
        <button
          type="button"
          className="studio-btn"
          onClick={() => {
            void loadProjectsAndHooks().then(() => refreshHooks());
          }}
        >
          Yenile
        </button>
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

      {overview && overview.errors.length > 0 && (
        <div
          className="small"
          style={{
            padding: "8px 12px",
            borderRadius: 8,
            background: "rgba(251, 191, 36, 0.12)",
            border: "1px solid rgba(251, 191, 36, 0.35)",
            color: "#fde68a",
          }}
        >
          <strong>Yapılandırma Uyarıları:</strong>
          <ul style={{ margin: "4px 0 0 18px", padding: 0 }}>
            {overview.errors.map((errMsg, idx) => (
              <li key={idx}>{errMsg}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Scope & Project Selector */}
      <div
        style={{
          padding: 12,
          borderRadius: 10,
          border: "1px solid var(--border, #2a2f3a)",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button
            type="button"
            className={scope === "project" ? "studio-btn primary" : "studio-btn"}
            onClick={() => {
              setScope("project");
              resetForm();
              setTestResult(null);
              setError(null);
            }}
          >
            Proje Hook'ları ({projectCount})
          </button>
          <button
            type="button"
            className={scope === "user" ? "studio-btn primary" : "studio-btn"}
            onClick={() => {
              setScope("user");
              resetForm();
              setTestResult(null);
              setError(null);
            }}
          >
            Kullanıcı Hook'ları — Global ({userCount})
          </button>
        </div>

        {scope === "project" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span className="small muted">
              Proje hook'ları seçili projede geçerlidir. Sohbette bir klasör seçtiğinizde o klasör otomatik olarak proje listesine eklenir.
            </span>
            {projectsWithWorkspace.length > 0 ? (
              <select
                value={selectedProjectId}
                onChange={(e) => {
                  setSelectedProjectId(e.target.value);
                  setTestResult(null);
                  resetForm();
                  setError(null);
                }}
                style={INPUT_STYLE}
              >
                {projectsWithWorkspace.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} — {p.workspaceDir}
                  </option>
                ))}
              </select>
            ) : (
              <div className="small muted">
                Henüz klasöre bağlı bir proje yok. Bir sohbette çalışma klasörü seçtiğinizde proje otomatik olarak oluşturulur.
              </div>
            )}
          </div>
        ) : (
          <div className="small muted">
            Global kullanıcı hook'ları seçili projeden bağımsız olarak tüm projelerde otomatik çalışır.
          </div>
        )}

        {activeFilePath && (
          <div
            className="small muted"
            style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
          >
            <span
              style={{
                padding: "2px 8px",
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 600,
                background: activeFileExists
                  ? "rgba(52, 211, 153, 0.14)"
                  : "rgba(148, 163, 184, 0.14)",
                color: activeFileExists ? "#34d399" : "#94a3b8",
              }}
            >
              {activeFileExists ? "Dosya aktif" : "Kayıtlı dosya yok"}
            </span>
            <code style={{ fontSize: 11, wordBreak: "break-all" }}>{activeFilePath}</code>
          </div>
        )}
      </div>

      {/* Configured Hooks List */}
      <div
        style={{
          padding: 12,
          borderRadius: 10,
          border: "1px solid var(--border, #2a2f3a)",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <strong style={{ fontSize: 13 }}>
          {scope === "project"
            ? selectedProject
              ? `${selectedProject.name} — Proje Hook'ları`
              : "Proje Hook'ları"
            : "Global Kullanıcı Hook'ları"}{" "}
          ({flatRows.length})
        </strong>

        {flatRows.length === 0 ? (
          <div className="small muted">
            {scope === "project"
              ? selectedProject
                ? "Bu projede henüz tanımlı hook yok. Aşağıdaki formdan yeni bir hook ekleyebilirsiniz."
                : "Hook'ları görmek ve düzenlemek için yukarıdan bir proje seçin."
              : "Henüz global kullanıcı hook'u tanımlanmamış. Aşağıdaki formdan tüm projelerde geçerli bir hook ekleyebilirsiniz."}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {flatRows.map((row) => {
              const rowKey = `${row.event}:${row.index}`;
              const rowTest = testResult?.key === rowKey ? testResult.result : null;
              const meta = EVENT_META[row.event];
              return (
                <div
                  key={rowKey}
                  style={{
                    padding: "10px 12px",
                    borderRadius: 8,
                    background: "rgba(255,255,255,0.03)",
                    border: "1px solid var(--border, #2a2f3a)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span
                        className="small"
                        title={meta?.description}
                        style={{
                          padding: "2px 8px",
                          borderRadius: 999,
                          background: "rgba(99, 102, 241, 0.18)",
                          color: "#a5b4fc",
                          fontWeight: 600,
                        }}
                      >
                        {meta ? `${meta.label} (${row.event})` : row.event}
                      </span>
                      <code style={{ fontSize: 12 }}>{row.hook.command}</code>
                      {row.hook.matcher && (
                        <span className="small muted">filtre: /{row.hook.matcher}/</span>
                      )}
                      {row.hook.timeout && (
                        <span className="small muted">{row.hook.timeout}s</span>
                      )}
                      {row.hook.failClosed && (
                        <span className="small" style={{ color: "#fbbf24" }}>
                          failClosed
                        </span>
                      )}
                    </div>

                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="studio-btn"
                        disabled={testingKey === rowKey}
                        onClick={() => void handleTest(row)}
                      >
                        {testingKey === rowKey ? "Test..." : "Test Et"}
                      </button>
                      <button
                        type="button"
                        className="studio-btn"
                        onClick={() => startEdit(row)}
                      >
                        Düzenle
                      </button>
                      <button
                        type="button"
                        className="studio-btn"
                        onClick={() => void handleDelete(row)}
                      >
                        Sil
                      </button>
                    </div>
                  </div>

                  {rowTest && (
                    <div
                      className="small"
                      style={{
                        padding: "6px 10px",
                        borderRadius: 6,
                        background: "rgba(0,0,0,0.22)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 3,
                      }}
                    >
                      {!rowTest.ok ? (
                        <span style={{ color: "#f87171", fontWeight: 600 }}>
                          Test başarısız
                          {rowTest.permission === "deny" ? " — işlem engellenirdi" : " — hook çalışmadı"}
                        </span>
                      ) : (
                        <span
                          style={{
                            color: PERMISSION_BADGE[rowTest.permission].color,
                            fontWeight: 600,
                          }}
                        >
                          {PERMISSION_BADGE[rowTest.permission].label}
                        </span>
                      )}
                      {rowTest.userMessage && <span>Mesaj: {rowTest.userMessage}</span>}
                      {rowTest.additionalContext && (
                        <span>Ek bağlam: {rowTest.additionalContext}</span>
                      )}
                      {rowTest.error && (
                        <span style={{ color: "#fca5a5" }}>Hata: {rowTest.error}</span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Add / Edit Hook Form */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        style={{
          padding: 12,
          borderRadius: 10,
          border: "1px solid var(--border, #2a2f3a)",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <strong style={{ fontSize: 13 }}>
          {editing ? "Hook Düzenle" : "Yeni Hook Ekle"}
        </strong>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span className="small muted">Tetikleyici Olay</span>
            <select
              value={formEvent}
              onChange={(e) => {
                setFormEvent(e.target.value as HookEventName);
                setError(null);
              }}
              style={INPUT_STYLE}
            >
              {(overview?.availableEvents ?? (Object.keys(EVENT_META) as HookEventName[])).map(
                (ev) => (
                  <option key={ev} value={ev}>
                    {EVENT_META[ev]?.label ? `${EVENT_META[ev].label} (${ev})` : ev}
                  </option>
                ),
              )}
            </select>
            <span className="small muted">{EVENT_META[formEvent]?.description}</span>
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span className="small muted">Filtre / Matcher (JS Regex, isteğe bağlı)</span>
            <input
              type="text"
              value={formMatcher}
              onChange={(e) => {
                setFormMatcher(e.target.value);
                setError(null);
              }}
              placeholder="Örn. ^(read_file|write_file)$ veya curl"
              style={INPUT_STYLE}
            />
            <span className="small muted">Boş bırakılırsa olayın tüm çağrılarında çalışır.</span>
          </label>
        </div>

        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span className="small muted">Çalıştırılacak Komut</span>
          <input
            type="text"
            value={formCommand}
            onChange={(e) => {
              setFormCommand(e.target.value);
              setError(null);
            }}
            placeholder={
              scope === "project"
                ? "Örn. node .agentic/hooks/guard-sensitive-files.mjs"
                : "Örn. node hooks/audit.mjs"
            }
            style={{ ...INPUT_STYLE, fontFamily: "monospace" }}
          />
        </label>

        <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
          <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span className="small muted">Zaman aşımı (sn):</span>
            <input
              type="number"
              min={1}
              max={120}
              value={formTimeout}
              onChange={(e) => setFormTimeout(e.target.value)}
              style={{ ...INPUT_STYLE, width: 68, padding: "4px 6px" }}
            />
          </label>

          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              cursor: "pointer",
              whiteSpace: "nowrap",
            }}
          >
            <input
              type="checkbox"
              checked={formFailClosed}
              onChange={(e) => setFormFailClosed(e.target.checked)}
            />
            <span className="small">Hata olursa işlemi engelle</span>
          </label>

          <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
            {editing && (
              <button type="button" className="studio-btn" onClick={resetForm}>
                İptal
              </button>
            )}
            <button
              type="submit"
              className="studio-btn primary"
              disabled={saving || (scope === "project" && !selectedProject)}
            >
              {saving ? "Kaydediliyor..." : editing ? "Güncelle" : "Ekle ve Kaydet"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
