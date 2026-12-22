import { mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { AppDatabase } from "./db.ts";
import { listMessages } from "./chat.ts";
import { getWorkflow } from "./workflows.ts";
import { HttpError } from "./providers.ts";
import { formatSourcesForAnswer, type RagSource } from "./rag.ts";

function slugify(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9\p{L}]+/giu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "disa-aktarim";
}

function timestampSlug(): string {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

export function suggestMarkdownFilename(prefix: string, title: string): string {
  return `${prefix}-${slugify(title)}-${timestampSlug()}.md`;
}

export async function writeMarkdownToPath(
  targetPath: string,
  markdown: string,
): Promise<{ path: string; filename: string; bytes: number; markdown: string }> {
  const normalized = resolve(targetPath);
  const finalPath = normalized.toLowerCase().endsWith(".md") ? normalized : `${normalized}.md`;
  await mkdir(dirname(finalPath), { recursive: true });
  await writeFile(finalPath, markdown, "utf8");
  return {
    path: finalPath,
    filename: basename(finalPath),
    bytes: Buffer.byteLength(markdown, "utf8"),
    markdown,
  };
}

export async function writeMarkdownFile(
  workspaceDir: string,
  prefix: string,
  title: string,
  markdown: string,
): Promise<{ path: string; filename: string; bytes: number; markdown: string }> {
  const exportDir = resolve(workspaceDir, "exports");
  await mkdir(exportDir, { recursive: true });
  const filename = `${prefix}-${slugify(title)}-${timestampSlug()}.md`;
  const fullPath = join(exportDir, filename);
  await writeFile(fullPath, markdown, "utf8");
  return {
    path: fullPath,
    filename,
    bytes: Buffer.byteLength(markdown, "utf8"),
    markdown,
  };
}

export async function writeVersionedMarkdownFile(
  workspaceDir: string,
  category: string,
  title: string,
  markdown: string,
  sources?: RagSource[],
): Promise<{
  path: string;
  filename: string;
  category: string;
  version: number;
  bytes: number;
  markdown: string;
}> {
  const safeCategory = slugify(category || "genel");
  const slug = slugify(title);
  const categoryDir = resolve(workspaceDir, "exports", safeCategory);
  await mkdir(categoryDir, { recursive: true });

  let maxVersion = 0;
  try {
    const entries = await readdir(categoryDir);
    const pattern = new RegExp(`^${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-v(\\d+)\\.md$`);
    for (const entry of entries) {
      const match = entry.match(pattern);
      if (match) {
        const num = Number(match[1]);
        if (Number.isFinite(num) && num > maxVersion) {
          maxVersion = num;
        }
      }
    }
  } catch {
    // dizin boş veya yeni oluşturuldu
  }

  const version = maxVersion + 1;
  const sourcesBlock = sources && sources.length > 0 ? formatSourcesForAnswer(sources) : "";
  const finalMarkdown =
    sourcesBlock && !markdown.includes("## Kaynaklar") && !markdown.includes("### Kaynaklar")
      ? `${markdown.trimEnd()}\n\n${sourcesBlock}\n`
      : markdown;

  const filename = `${slug}-v${version}.md`;
  const fullPath = join(categoryDir, filename);
  await writeFile(fullPath, finalMarkdown, "utf8");

  return {
    path: fullPath,
    filename,
    category: safeCategory,
    version,
    bytes: Buffer.byteLength(finalMarkdown, "utf8"),
    markdown: finalMarkdown,
  };
}

export function buildChatMarkdown(db: AppDatabase, chatId: string): { title: string; markdown: string } {
  const chat = db
    .prepare("SELECT id, title, model, created_at, updated_at FROM chats WHERE id = ?")
    .get(chatId) as
    | { id: string; title: string; model: string | null; created_at: string; updated_at: string }
    | undefined;
  if (!chat) {
    throw new HttpError(404, "Dışa aktarılacak sohbet bulunamadı.");
  }

  const messages = listMessages(db, chatId);
  const lines: string[] = [
    `# ${chat.title}`,
    "",
    `- **Tür:** Sohbet`,
    `- **Kimlik:** \`${chat.id}\``,
    `- **Model:** ${chat.model ?? "-"}`,
    `- **Oluşturulma:** ${chat.created_at}`,
    `- **Güncelleme:** ${chat.updated_at}`,
    "",
    "---",
    "",
  ];

  for (const m of messages) {
    const who = m.role === "user" ? "Kullanıcı" : m.model ? `Asistan (${m.model})` : "Asistan";
    lines.push(`## ${who} · ${m.createdAt}`, "", m.content, "");
  }

  return { title: chat.title, markdown: lines.join("\n") };
}

export function buildWorkflowMarkdown(db: AppDatabase, workflowId: string): { title: string; markdown: string } {
  const wf = getWorkflow(db, workflowId);
  if (!wf) {
    throw new HttpError(404, "Dışa aktarılacak iş akışı bulunamadı.");
  }

  const lines: string[] = [
    `# ${wf.name}`,
    "",
    `- **Tür:** İş Akışı Tanımı`,
    `- **Mod:** ${wf.mode}`,
    `- **Kimlik:** \`${wf.id}\``,
    wf.description ? `- **Açıklama:** ${wf.description}` : "",
    "",
    "## Adımlar",
    "",
  ].filter((l) => l !== "");

  wf.steps.forEach((step, idx) => {
    lines.push(
      `### ${idx + 1}. ${step.name}`,
      `- **Hedef:** ${step.targetType} (${step.agentId ?? step.cliToolId ?? step.model ?? "-"})`,
      step.instruction ? `- **Talimat:** ${step.instruction}` : "",
      "",
    );
  });

  return { title: wf.name, markdown: lines.join("\n") };
}

export function buildWorkflowRunMarkdown(db: AppDatabase, runId: string): { title: string; markdown: string } {
  const run = db
    .prepare(
      `SELECT id, workflow_name, mode, input, workspace_dir, status, final_output, error, started_at, finished_at
       FROM workflow_runs WHERE id = ?`,
    )
    .get(runId) as
    | {
        id: string;
        workflow_name: string;
        mode: string;
        input: string;
        workspace_dir: string;
        status: string;
        final_output: string;
        error: string | null;
        started_at: string;
        finished_at: string | null;
      }
    | undefined;
  if (!run) {
    throw new HttpError(404, "Dışa aktarılacak iş akışı çalıştırması bulunamadı.");
  }

  const steps = db
    .prepare(
      `SELECT step_index, step_name, target_label, prompt, output, status, error
       FROM workflow_run_steps WHERE run_id = ? ORDER BY step_index ASC`,
    )
    .all(runId) as Array<{
    step_index: number;
    step_name: string;
    target_label: string;
    prompt: string;
    output: string;
    status: string;
    error: string | null;
  }>;

  const lines: string[] = [
    `# ${run.workflow_name}`,
    "",
    `- **Tür:** İş Akışı Çalıştırması`,
    `- **Mod:** ${run.mode}`,
    `- **Durum:** ${run.status}`,
    `- **Başlangıç:** ${run.started_at}`,
    `- **Bitiş:** ${run.finished_at ?? "-"}`,
    `- **Çalışma Klasörü:** \`${run.workspace_dir}\``,
    "",
    "## Girdi",
    "",
    run.input,
    "",
    "## Adımlar",
    "",
  ];

  for (const s of steps) {
    lines.push(
      `### ${s.step_index + 1}. ${s.step_name} (${s.status})`,
      `- **Hedef:** ${s.target_label}`,
      "",
      s.output || s.error || "(Çıktı yok)",
      "",
    );
  }

  if (run.final_output) {
    lines.push("## Sonuç", "", run.final_output, "");
  }

  return { title: run.workflow_name, markdown: lines.join("\n") };
}

export function buildStudioTaskMarkdown(input: {
  title: string;
  messages: Array<{ sender: string; time?: string; text: string }>;
  nodes?: Array<{ name: string; role?: string; status?: string; output?: string }>;
}): string {
  const lines: string[] = [
    `# ${input.title || "Görev Sohbeti"}`,
    "",
    `- **Tür:** Agentic Studio Görev Dışa Aktarımı`,
    `- **Tarih:** ${new Date().toISOString()}`,
    "",
    "## Sohbet",
    "",
  ];

  for (const m of input.messages) {
    lines.push(`### ${m.sender}${m.time ? ` · ${m.time}` : ""}`, "", m.text, "");
  }

  if (input.nodes && input.nodes.length > 0) {
    lines.push("## Ajan Çıktıları", "");
    for (const n of input.nodes) {
      if (!n.output) continue;
      lines.push(
        `### ${n.name}${n.role ? ` (${n.role})` : ""}${n.status ? ` · ${n.status}` : ""}`,
        "",
        n.output,
        "",
      );
    }
  }

  return lines.join("\n");
}
