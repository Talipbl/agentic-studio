import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { listAgents, updateAgent, type ToolName } from "./agents.ts";
import { createChat } from "./chat.ts";
import { MAX_ATTACHMENT_BYTES, sniffImageMime, type ChatImage } from "./attachments.ts";
import {
  completeTodoByIdOrTitle,
  createNote,
  createRecurringTask,
  createTodo,
  listNotes,
  listRecurringTasks,
  listTodos,
  listUpcomingEvents,
  searchNotes,
} from "./assistant.ts";
import type { AppDatabase } from "./db.ts";
import { searchMemory } from "./rag.ts";
import { checkCommandSandbox, getSandboxMode, recordCommandLog } from "./security.ts";

export type ToolDefinition = {
  type: "function";
  function: {
    name: ToolName;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ToolExecutionResult = {
  ok: boolean;
  output: string;
  // Modele bir sonraki turda görsel olarak iletilecek içerik (yalnızca read_image).
  images?: ChatImage[];
};

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", ".data", "target", "gen"]);
const MAX_READ_BYTES = 32_768;
const MAX_SEARCH_FILE_BYTES = 262_144;
const TERMINAL_TIMEOUT_MS = 15_000;
const MAX_TERMINAL_OUTPUT = 16_384;

export function isRiskyTool(name: ToolName): boolean {
  return (
    name === "write_file" ||
    name === "run_terminal" ||
    name === "open_new_chat" ||
    name === "update_agent_instructions"
  );
}

const TOOL_DEFINITIONS: Record<ToolName, ToolDefinition> = {
  read_file: {
    type: "function",
    function: {
      name: "read_file",
      description: "Çalışma klasöründeki bir metin dosyasını okur.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Çalışma klasörüne göre dosya yolu (örn. package.json)." },
          maxBytes: { type: "number", description: "Okunacak en fazla bayt sayısı (varsayılan 32768)." },
        },
        required: ["path"],
      },
    },
  },
  read_image: {
    type: "function",
    function: {
      name: "read_image",
      description:
        "Çalışma klasöründeki bir görseli (PNG, JPEG, WEBP, GIF) okur ve içeriğini modele iletir. Görme destekli bir model gerektirir.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Çalışma klasörüne göre görsel dosya yolu (örn. docs/diagram.png)." },
        },
        required: ["path"],
      },
    },
  },
  write_file: {
    type: "function",
    function: {
      name: "write_file",
      description: "Çalışma klasöründe bir dosya oluşturur veya üzerine yazar.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Yazılacak dosyanın çalışma klasörüne göre yolu." },
          content: { type: "string", description: "Dosyaya yazılacak UTF-8 metin içeriği." },
        },
        required: ["path", "content"],
      },
    },
  },
  search_dir: {
    type: "function",
    function: {
      name: "search_dir",
      description:
        "Çalışma klasöründe dosya listeler veya dosya adları ile içeriklerinde metin arar.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Arama başlangıç alt klasörü (varsayılan '.')." },
          query: { type: "string", description: "Aranacak metin. Boş bırakılırsa dosyaları listeler." },
          maxResults: { type: "number", description: "En fazla sonuç sayısı (varsayılan 40)." },
        },
      },
    },
  },
  run_terminal: {
    type: "function",
    function: {
      name: "run_terminal",
      description: "Çalışma klasöründe bir terminal/kabuk komutu çalıştırır ve çıktısını döner.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Çalıştırılacak komut." },
          cwd: { type: "string", description: "İsteğe bağlı alt klasör (varsayılan çalışma klasörü)." },
        },
        required: ["command"],
      },
    },
  },
  save_note: {
    type: "function",
    function: {
      name: "save_note",
      description: "Kullanıcının kişisel not defterine yeni bir not kaydeder ve belleğe işler.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Not başlığı." },
          content: { type: "string", description: "Not içeriği." },
          tags: {
            type: "array",
            items: { type: "string" },
            description: "İsteğe bağlı etiketler.",
          },
        },
        required: ["content"],
      },
    },
  },
  search_notes: {
    type: "function",
    function: {
      name: "search_notes",
      description: "Kayıtlı kişisel notlarda arama yapar veya son notları listeler.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Aranacak anahtar kelime. Boşsa son notlar döner." },
          limit: { type: "number", description: "En fazla not sayısı (varsayılan 10)." },
        },
      },
    },
  },
  add_todo: {
    type: "function",
    function: {
      name: "add_todo",
      description: "Kullanıcının yapılacaklar listesine yeni bir görev ekler.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Yapılacak görevin başlığı." },
          notes: { type: "string", description: "İsteğe bağlı açıklama." },
          priority: {
            type: "string",
            enum: ["low", "normal", "high"],
            description: "Öncelik (low, normal, high).",
          },
          dueAt: { type: "string", description: "İsteğe bağlı son tarih (YYYY-MM-DD)." },
        },
        required: ["title"],
      },
    },
  },
  list_todos: {
    type: "function",
    function: {
      name: "list_todos",
      description: "Yapılacaklar listesini getirir.",
      parameters: {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: ["open", "done", "all"],
            description: "Filtre: open (varsayılan), done veya all.",
          },
        },
      },
    },
  },
  complete_todo: {
    type: "function",
    function: {
      name: "complete_todo",
      description: "Bir yapılacak maddesini tamamlandı olarak işaretler.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "Yapılacak kimliği (biliniyorsa)." },
          title: { type: "string", description: "Tamamlanacak görevin başlığından bir parça." },
        },
      },
    },
  },
  manage_recurring: {
    type: "function",
    function: {
      name: "manage_recurring",
      description: "Tekrarlayan görevleri listeler veya yeni tekrarlayan görev ekler.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "add"], description: "list veya add." },
          title: { type: "string", description: "action=add ise görev başlığı." },
          description: { type: "string", description: "İsteğe bağlı açıklama." },
          schedule: {
            type: "string",
            enum: ["daily", "weekdays", "weekly", "monthly"],
            description: "Tekrar sıklığı (varsayılan daily).",
          },
          timeOfDay: { type: "string", description: "Saat (HH:MM, varsayılan 09:00)." },
        },
        required: ["action"],
      },
    },
  },
  read_calendar: {
    type: "function",
    function: {
      name: "read_calendar",
      description: "İsteğe bağlı takvim bağlıysa yaklaşan etkinlikleri okur.",
      parameters: {
        type: "object",
        properties: {
          days: { type: "number", description: "Kaç gün ilerisi okunsun (varsayılan 14)." },
        },
      },
    },
  },
  recall_memory: {
    type: "function",
    function: {
      name: "recall_memory",
      description: "Önceki sohbetlerden, görevlerden ve kaydedilmiş notlardan kısa bellek arar.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Hatırlanmak istenen konu veya anahtar kelime." },
          limit: { type: "number", description: "En fazla kayıt sayısı (varsayılan 6)." },
        },
        required: ["query"],
      },
    },
  },
  open_new_chat: {
    type: "function",
    function: {
      name: "open_new_chat",
      description: "Yeni bir sohbet penceresi/oturumu açar (kullanıcı onayı gerektirir).",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Yeni sohbet penceresinin başlığı." },
          initialMessage: {
            type: "string",
            description: "İsteğe bağlı ilk görev veya başlangıç mesajı.",
          },
          reason: { type: "string", description: "Yeni sohbet açma gerekçesi." },
        },
      },
    },
  },
  update_agent_instructions: {
    type: "function",
    function: {
      name: "update_agent_instructions",
      description:
        "Başka bir ajanın sistem talimatını (systemPrompt) günceller (kullanıcı onayı gerektirir).",
      parameters: {
        type: "object",
        properties: {
          agentId: { type: "string", description: "Hedef ajanın kimliği veya adı." },
          systemPrompt: { type: "string", description: "Ajan için yeni sistem talimatı." },
          reason: { type: "string", description: "Talimat değişikliğinin gerekçesi." },
        },
        required: ["agentId", "systemPrompt"],
      },
    },
  },
  ask_user: {
    type: "function",
    function: {
      name: "ask_user",
      description:
        "Kullanıcıya seçenekli bir soru sorar ve yanıtını bekler. Yalnızca gerçekten belirsiz ve kritik bir karar varsa kullan; makul bir varsayımla ilerleyebiliyorsan sorma. Seçenekler somut ve kısa olsun (en fazla 5).",
      parameters: {
        type: "object",
        properties: {
          question: { type: "string", description: "Kullanıcıya sorulacak kısa, net soru (Türkçe)." },
          options: {
            type: "array",
            description: "Seçenekler (en fazla 5). Boş bırakılabilir; o zaman serbest metin yanıtı beklenir.",
            items: {
              type: "object",
              properties: {
                id: { type: "string", description: "Kısa kimlik (örn. fast, parallel)." },
                label: { type: "string", description: "Kullanıcıya gösterilen seçenek metni." },
                description: { type: "string", description: "Seçeneğin kısa açıklaması (isteğe bağlı)." },
              },
              required: ["label"],
            },
          },
          allowFreeText: {
            type: "boolean",
            description: "Kullanıcı seçeneklerin dışında serbest metin yazabilsin mi (varsayılan true).",
          },
        },
        required: ["question"],
      },
    },
  },
};

export function getToolDefinitions(tools: ToolName[]): ToolDefinition[] {
  return tools.map((name) => TOOL_DEFINITIONS[name]).filter(Boolean);
}

export function resolveSafePath(workspaceDir: string, targetPath: string): string {
  const root = resolve(workspaceDir);
  const resolved = resolve(root, targetPath || ".");
  const rel = relative(root, resolved);
  if (rel.startsWith("..") || rel.includes(`..${sep}`) || resolve(root, rel) !== resolved) {
    throw new Error(`Yol çalışma klasörü dışına çıkamaz: ${targetPath}`);
  }
  return resolved;
}

async function runReadFile(args: Record<string, unknown>, workspaceDir: string): Promise<ToolExecutionResult> {
  const rawPath = typeof args.path === "string" ? args.path.trim() : "";
  if (!rawPath) {
    return { ok: false, output: "path parametresi gereklidir." };
  }
  const fullPath = resolveSafePath(workspaceDir, rawPath);
  const maxBytes =
    typeof args.maxBytes === "number" && args.maxBytes > 0
      ? Math.min(args.maxBytes, 131_072)
      : MAX_READ_BYTES;

  const buffer = await readFile(fullPath);
  const truncated = buffer.byteLength > maxBytes;
  const text = buffer.subarray(0, maxBytes).toString("utf8");
  return {
    ok: true,
    output: truncated ? `${text}\n\n[… dosya ${maxBytes} bayt ile kırpıldı, toplam ${buffer.byteLength} bayt]` : text,
  };
}

async function runReadImage(args: Record<string, unknown>, workspaceDir: string): Promise<ToolExecutionResult> {
  const rawPath = typeof args.path === "string" ? args.path.trim() : "";
  if (!rawPath) {
    return { ok: false, output: "path parametresi gereklidir." };
  }
  const fullPath = resolveSafePath(workspaceDir, rawPath);
  const info = await stat(fullPath);
  if (!info.isFile()) {
    return { ok: false, output: `Görsel dosyası değil: ${rawPath}` };
  }
  if (info.size > MAX_ATTACHMENT_BYTES) {
    return { ok: false, output: `Görsel çok büyük (en fazla ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB).` };
  }
  const buffer = await readFile(fullPath);
  const mime = sniffImageMime(buffer);
  if (!mime) {
    return { ok: false, output: "Dosya desteklenen bir görsel değil (PNG, JPEG, WEBP veya GIF bekleniyor)." };
  }
  const fileName = basename(fullPath);
  return {
    ok: true,
    output: `Görsel okundu: ${rawPath} (${mime}, ${buffer.byteLength} bayt). İçeriği modele iletildi.`,
    images: [{ mime, base64: buffer.toString("base64"), fileName }],
  };
}

async function runWriteFile(args: Record<string, unknown>, workspaceDir: string): Promise<ToolExecutionResult> {
  const rawPath = typeof args.path === "string" ? args.path.trim() : "";
  const content = typeof args.content === "string" ? args.content : null;
  if (!rawPath || content === null) {
    return { ok: false, output: "path ve content parametreleri gereklidir." };
  }
  const fullPath = resolveSafePath(workspaceDir, rawPath);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, "utf8");
  const rel = relative(resolve(workspaceDir), fullPath) || rawPath;
  return {
    ok: true,
    output: `Dosya yazıldı: ${rel} (${Buffer.byteLength(content, "utf8")} bayt)`,
  };
}

async function runSearchDir(args: Record<string, unknown>, workspaceDir: string): Promise<ToolExecutionResult> {
  const subPath = typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
  const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
  const maxResults =
    typeof args.maxResults === "number" && args.maxResults > 0 ? Math.min(args.maxResults, 200) : 40;

  const root = resolve(workspaceDir);
  const startDir = resolveSafePath(root, subPath);
  const results: string[] = [];

  async function walk(dir: string): Promise<void> {
    if (results.length >= maxResults) {
      return;
    }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (results.length >= maxResults) {
        return;
      }
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) {
          continue;
        }
        await walk(resolve(dir, entry.name));
        continue;
      }
      const fullPath = resolve(dir, entry.name);
      const relPath = relative(root, fullPath).replace(/\\/g, "/");

      if (!query) {
        results.push(relPath);
        continue;
      }

      if (relPath.toLowerCase().includes(query)) {
        results.push(`[dosya] ${relPath}`);
        if (results.length >= maxResults) {
          return;
        }
      }

      const info = await stat(fullPath).catch(() => null);
      if (!info || info.size > MAX_SEARCH_FILE_BYTES) {
        continue;
      }
      const buf = await readFile(fullPath).catch(() => null);
      if (!buf || buf.includes(0)) {
        continue;
      }
      const lines = buf.toString("utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length && results.length < maxResults; i++) {
        if (lines[i].toLowerCase().includes(query)) {
          results.push(`${relPath}:${i + 1}: ${lines[i].trim().slice(0, 180)}`);
        }
      }
    }
  }

  await walk(startDir);
  if (results.length === 0) {
    return { ok: true, output: query ? `"${query}" için eşleşme bulunamadı.` : "Klasör boş." };
  }
  return { ok: true, output: results.join("\n") };
}

async function runTerminal(args: Record<string, unknown>, workspaceDir: string): Promise<ToolExecutionResult> {
  const command = typeof args.command === "string" ? args.command.trim() : "";
  if (!command) {
    return { ok: false, output: "command parametresi gereklidir." };
  }
  const cwd =
    typeof args.cwd === "string" && args.cwd.trim()
      ? resolveSafePath(workspaceDir, args.cwd.trim())
      : resolve(workspaceDir);

  return new Promise((resolvePromise) => {
    const isWin = process.platform === "win32";
    const child = spawn(
      isWin ? "powershell.exe" : "sh",
      isWin ? ["-NoProfile", "-Command", command] : ["-c", command],
      { cwd, windowsHide: true },
    );

    let output = "";
    let timedOut = false;

    const append = (chunk: Buffer) => {
      if (output.length >= MAX_TERMINAL_OUTPUT) {
        return;
      }
      output += chunk.toString("utf8").slice(0, MAX_TERMINAL_OUTPUT - output.length);
    };

    child.stdout.on("data", append);
    child.stderr.on("data", append);

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, TERMINAL_TIMEOUT_MS);

    child.on("error", (error) => {
      clearTimeout(timer);
      resolvePromise({ ok: false, output: `Komut başlatılamadı: ${error.message}` });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const trimmed = output.trim();
      if (timedOut) {
        resolvePromise({
          ok: false,
          output: `${trimmed}\n[Komut ${TERMINAL_TIMEOUT_MS / 1000} sn zaman aşımına uğradı]`.trim(),
        });
        return;
      }
      resolvePromise({
        ok: code === 0,
        output: trimmed || `(Çıkış kodu: ${code ?? 0}, çıktı yok)`,
      });
    });
  });
}

function runAssistantTool(
  name: ToolName,
  args: Record<string, unknown>,
  db?: AppDatabase,
): ToolExecutionResult {
  if (!db) {
    return { ok: false, output: "Kişisel asistan araçları için veritabanı bağlantısı gerekli." };
  }

  switch (name) {
    case "save_note": {
      const note = createNote(db, {
        title: args.title,
        content: args.content,
        tags: args.tags,
      });
      return {
        ok: true,
        output: `Not kaydedildi (id: ${note.id}): "${note.title}"\n${note.content}`,
      };
    }
    case "search_notes": {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      const limit = typeof args.limit === "number" && args.limit > 0 ? Math.min(args.limit, 30) : 10;
      const notes = query ? searchNotes(db, query, limit) : listNotes(db, undefined, limit);
      if (notes.length === 0) {
        return {
          ok: true,
          output: query ? `"${query}" ile eşleşen not bulunamadı.` : "Henüz kayıtlı not yok.",
        };
      }
      return {
        ok: true,
        output: notes
          .map(
            (n) =>
              `- [${n.title}] (${n.updatedAt})${n.tags.length ? ` #${n.tags.join(" #")}` : ""}\n  ${n.content}`,
          )
          .join("\n"),
      };
    }
    case "add_todo": {
      const todo = createTodo(db, {
        title: args.title,
        notes: args.notes,
        priority: args.priority,
        dueAt: args.dueAt,
      });
      return {
        ok: true,
        output: `Yapılacak eklendi (id: ${todo.id}): "${todo.title}" (öncelik: ${todo.priority}${todo.dueAt ? `, tarih: ${todo.dueAt}` : ""})`,
      };
    }
    case "list_todos": {
      const status =
        args.status === "open" || args.status === "done" || args.status === "all"
          ? args.status
          : "open";
      const todos = listTodos(db, status);
      if (todos.length === 0) {
        return { ok: true, output: "Bu filtrede yapılacak bulunamadı." };
      }
      return {
        ok: true,
        output: todos
          .map(
            (t) =>
              `- [${t.status === "done" ? "x" : " "}] ${t.title} (id: ${t.id}, öncelik: ${t.priority}${t.dueAt ? `, tarih: ${t.dueAt}` : ""})${t.notes ? ` — ${t.notes}` : ""}`,
          )
          .join("\n"),
      };
    }
    case "complete_todo": {
      const completed = completeTodoByIdOrTitle(db, {
        id: typeof args.id === "string" ? args.id : undefined,
        title: typeof args.title === "string" ? args.title : undefined,
      });
      if (!completed) {
        return { ok: false, output: "Eşleşen açık bir yapılacak bulunamadı." };
      }
      return { ok: true, output: `Tamamlandı olarak işaretlendi: "${completed.title}"` };
    }
    case "manage_recurring": {
      const action = args.action === "add" ? "add" : "list";
      if (action === "add") {
        const task = createRecurringTask(db, {
          title: args.title,
          description: args.description,
          schedule: args.schedule,
          timeOfDay: args.timeOfDay,
        });
        return {
          ok: true,
          output: `Tekrarlayan görev eklendi: "${task.title}" (${task.schedule}, saat ${task.timeOfDay}, sonraki: ${task.nextRunAt ?? "-"})`,
        };
      }
      const tasks = listRecurringTasks(db);
      if (tasks.length === 0) {
        return { ok: true, output: "Henüz tekrarlayan görev yok." };
      }
      return {
        ok: true,
        output: tasks
          .map(
            (t) =>
              `- [${t.enabled ? "aktif" : "pasif"}] ${t.title} (${t.schedule} · ${t.timeOfDay}, sonraki: ${t.nextRunAt ?? "-"})`,
          )
          .join("\n"),
      };
    }
    case "read_calendar": {
      const days = typeof args.days === "number" && args.days > 0 ? Math.min(args.days, 90) : 14;
      const cal = listUpcomingEvents(db, { days, limit: 30 });
      if (!cal.connected) {
        return {
          ok: true,
          output:
            "Bağlı takvim yok. Kullanıcı Asistan → Takvim sekmesinden isteğe bağlı olarak ICS URL, yerel .ics dosyası veya yerel takvim bağlayabilir.",
        };
      }
      if (cal.events.length === 0) {
        return { ok: true, output: `Önümüzdeki ${days} gün içinde kayıtlı takvim etkinliği yok.` };
      }
      return {
        ok: true,
        output: cal.events
          .map(
            (ev) =>
              `- ${ev.startAt}${ev.allDay ? " (Tüm gün)" : ""} · ${ev.title}${ev.location ? ` @ ${ev.location}` : ""} [${ev.sourceName}]${ev.description ? `\n  ${ev.description.slice(0, 140)}` : ""}`,
          )
          .join("\n"),
      };
    }
    case "recall_memory": {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      const limit = typeof args.limit === "number" && args.limit > 0 ? Math.min(args.limit, 15) : 6;
      const hits = searchMemory(db, { query: query || "bellek", limit });
      const notes = query ? searchNotes(db, query, 5) : listNotes(db, undefined, 5);
      const parts: string[] = [];
      if (notes.length > 0) {
        parts.push(
          "Kayıtlı notlar:\n" +
            notes.map((n) => `- ${n.title}: ${n.content}`).join("\n"),
        );
      }
      if (hits.length > 0) {
        parts.push(
          "Kısa bellek kayıtları:\n" +
            hits.map((h) => `- ${h.path}: ${h.snippet}`).join("\n"),
        );
      }
      if (parts.length === 0) {
        return { ok: true, output: "Bellekte ve notlarda eşleşen kayıt bulunamadı." };
      }
      return { ok: true, output: parts.join("\n\n") };
    }
    default:
      return { ok: false, output: `Bilinmeyen araç: ${String(name)}` };
  }
}

export async function executeTool(
  name: ToolName,
  args: Record<string, unknown>,
  workspaceDir: string,
  db?: AppDatabase,
): Promise<ToolExecutionResult> {
  try {
    switch (name) {
      case "read_file":
        return await runReadFile(args, workspaceDir);
      case "read_image":
        return await runReadImage(args, workspaceDir);
      case "ask_user":
        // Soru akışı sohbet döngüsünde (index.ts) yönetilir; buraya düşmesi, etkileşimli bir oturum olmadığı anlamına gelir.
        return {
          ok: false,
          output:
            "ask_user yalnızca etkileşimli bir sohbet oturumunda kullanılabilir. Bu akışta kullanıcıya sorulamaz; en makul varsayılan yaklaşımla devam et ve varsayımını çıktıda belirt.",
        };
      case "write_file": {
        const started = Date.now();
        const mode = db ? getSandboxMode(db) : "workspace";
        const res = await runWriteFile(args, workspaceDir);
        if (db) {
          recordCommandLog(db, {
            toolName: "write_file",
            command: typeof args.path === "string" ? args.path : "(dosya)",
            workspaceDir,
            sandboxMode: mode,
            status: res.ok ? "ok" : "error",
            approved: true,
            durationMs: Date.now() - started,
            outputPreview: res.output,
          });
        }
        return res;
      }
      case "search_dir":
        return await runSearchDir(args, workspaceDir);
      case "run_terminal": {
        const started = Date.now();
        const cmd = typeof args.command === "string" ? args.command.trim() : "";
        const mode = db ? getSandboxMode(db) : "workspace";
        const check = checkCommandSandbox(cmd, mode);
        if (!check.allowed) {
          const msg = check.reason ?? "Komut sandbox politikası tarafından engellendi.";
          if (db) {
            recordCommandLog(db, {
              toolName: "run_terminal",
              command: cmd,
              workspaceDir,
              sandboxMode: mode,
              status: "blocked",
              approved: false,
              durationMs: Date.now() - started,
              outputPreview: msg,
            });
          }
          return { ok: false, output: msg };
        }
        const res = await runTerminal(args, workspaceDir);
        if (db) {
          recordCommandLog(db, {
            toolName: "run_terminal",
            command: cmd,
            workspaceDir,
            sandboxMode: mode,
            status: res.ok ? "ok" : "error",
            approved: true,
            durationMs: Date.now() - started,
            outputPreview: res.output,
          });
        }
        return res;
      }
      case "save_note":
      case "search_notes":
      case "add_todo":
      case "list_todos":
      case "complete_todo":
      case "manage_recurring":
      case "read_calendar":
      case "recall_memory":
        return runAssistantTool(name, args, db);
      case "open_new_chat": {
        if (!db) {
          return { ok: false, output: "Yeni sohbet açmak için veritabanı bağlantısı gerekli." };
        }
        const title =
          typeof args.title === "string" && args.title.trim() ? args.title.trim() : "Yeni sohbet";
        const chat = createChat(db, title);
        return {
          ok: true,
          output: `Yeni sohbet penceresi oluşturuldu: "${chat.title}" (id: ${chat.id})`,
        };
      }
      case "update_agent_instructions": {
        if (!db) {
          return { ok: false, output: "Ajan talimatı düzenlemek için veritabanı bağlantısı gerekli." };
        }
        const rawTarget = typeof args.agentId === "string" ? args.agentId.trim() : "";
        const nextPrompt =
          typeof args.systemPrompt === "string"
            ? args.systemPrompt.trim()
            : typeof args.newSystemPrompt === "string"
              ? args.newSystemPrompt.trim()
              : "";
        if (!rawTarget || !nextPrompt) {
          return { ok: false, output: "agentId ve systemPrompt parametreleri gereklidir." };
        }
        const all = listAgents(db);
        const target =
          all.find((a) => a.id === rawTarget) ??
          all.find((a) => a.name.toLowerCase() === rawTarget.toLowerCase());
        if (!target) {
          return { ok: false, output: `Hedef ajan bulunamadı: ${rawTarget}` };
        }
        const updated = updateAgent(db, target.id, {
          name: target.name,
          role: target.role,
          systemPrompt: nextPrompt,
          providerId: target.providerId,
          model: target.model,
          tools: target.tools,
        });
        if (!updated) {
          return { ok: false, output: "Ajan talimatı güncellenemedi." };
        }
        return {
          ok: true,
          output: `"${updated.name}" ajanının talimatı güncellendi.`,
        };
      }
      default:
        return { ok: false, output: `Bilinmeyen araç: ${String(name)}` };
    }
  } catch (error) {
    return {
      ok: false,
      output: error instanceof Error ? error.message : "Araç çalıştırılırken hata oluştu.",
    };
  }
}
