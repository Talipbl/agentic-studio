import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import type { Context } from "hono";
import { listTables, openDatabase, resolveDatabasePath } from "./db.ts";
import {
  appendMessage,
  chatExists,
  createChat,
  listChats,
  listMessages,
  streamCompletion,
  touchChat,
  type ChatTurn,
} from "./chat.ts";
import {
  DEFAULT_BASE_URLS,
  HttpError,
  PROVIDER_KINDS,
  checkOllama,
  createProvider,
  deleteProvider,
  getProviderRecord,
  listModels,
  listProviders,
} from "./providers.ts";
import {
  AVAILABLE_TOOLS,
  createAgent,
  deleteAgent,
  getAgent,
  listAgents,
  seedDefaultAgents,
  updateAgent,
  type ToolName,
} from "./agents.ts";
import { executeTool, getToolDefinitions, isRiskyTool } from "./tools.ts";
import { describeApproval, requestApproval, resolveApproval } from "./approvals.ts";
import { getAdapter, getAllAdapterStatuses } from "./cli-adapters/registry.ts";
import {
  createWorkflow,
  deleteWorkflow,
  getWorkflow,
  listWorkflows,
  seedDefaultWorkflows,
  updateWorkflow,
} from "./workflows.ts";
import {
  cancelWorkflowRun,
  getWorkflowRun,
  listWorkflowRuns,
  runSequentialWorkflow,
  runTeamWorkflow,
} from "./workflow-runner.ts";
import {
  DOMAIN_LABELS,
  TASK_DOMAINS,
  createPreset,
  deletePreset,
  isTaskDomain,
  listCapabilityProfiles,
  listEvaluations,
  listPresets,
  rateEvaluation,
  seedDefaultPresets,
  upsertCapabilityProfile,
  type CapabilityTargetType,
} from "./capabilities.ts";
import {
  buildInventory,
  executeOrchestration,
  planOrchestration,
  type OrchestratorPlan,
} from "./orchestrator.ts";

const host = process.env.MAR_HOST ?? "127.0.0.1";
const port = Number(process.env.MAR_PORT ?? "47821");
const dbPath = resolveDatabasePath();
const db = openDatabase(dbPath);
seedDefaultAgents(db);
seedDefaultWorkflows(db);
seedDefaultPresets(db);

const app = new Hono();

app.use(
  "*",
  cors({
    origin: [
      "http://localhost:1420",
      "http://127.0.0.1:1420",
      "https://tauri.localhost",
      "http://tauri.localhost",
    ],
  }),
);

app.onError((error, c) => {
  if (error instanceof HttpError) {
    return c.json({ error: error.message }, error.status as 400 | 404 | 502);
  }
  console.error(error);
  return c.json({ error: "Beklenmeyen bir sunucu hatası oluştu." }, 500);
});

function notFound(c: Context, message: string) {
  return c.json({ error: message }, 404);
}

app.get("/health", (c) => {
  return c.json({
    status: "hazir",
    service: "multi-agent-rag",
    database: true,
    dbPath,
    tables: listTables(db),
  });
});

// ---- Sağlayıcılar ----

app.get("/providers", (c) => {
  return c.json({ providers: listProviders(db), kinds: PROVIDER_KINDS, defaults: DEFAULT_BASE_URLS });
});

app.post("/providers", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçersiz istek gövdesi.");
  }
  const provider = createProvider(db, {
    name: String(body.name ?? ""),
    kind: body.kind,
    baseUrl: body.baseUrl,
    apiKey: body.apiKey,
  });
  return c.json({ provider }, 201);
});

app.delete("/providers/:id", (c) => {
  const removed = deleteProvider(db, c.req.param("id"));
  return removed ? c.json({ ok: true }) : notFound(c, "Sağlayıcı bulunamadı.");
});

app.get("/providers/:id/models", async (c) => {
  const record = getProviderRecord(db, c.req.param("id"));
  if (!record) {
    return notFound(c, "Sağlayıcı bulunamadı.");
  }
  const models = await listModels(record);
  return c.json({ models });
});

app.get("/ollama/status", async (c) => {
  const baseUrl = c.req.query("baseUrl") || DEFAULT_BASE_URLS.ollama;
  return c.json(await checkOllama(baseUrl));
});

// ---- Ajanlar ----

app.get("/agents", (c) => {
  return c.json({ agents: listAgents(db), availableTools: AVAILABLE_TOOLS });
});

app.post("/agents", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçersiz istek gövdesi.");
  }
  const agent = createAgent(db, body);
  return c.json({ agent }, 201);
});

app.put("/agents/:id", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçersiz istek gövdesi.");
  }
  const agent = updateAgent(db, c.req.param("id"), body);
  return agent ? c.json({ agent }) : notFound(c, "Ajan bulunamadı.");
});

app.delete("/agents/:id", (c) => {
  const removed = deleteAgent(db, c.req.param("id"));
  return removed ? c.json({ ok: true }) : notFound(c, "Ajan bulunamadı.");
});

app.get("/tools", (c) => {
  return c.json({ tools: AVAILABLE_TOOLS, defaultWorkspaceDir: process.cwd() });
});

app.post("/approvals/:id", async (c) => {
  const body = await c.req.json<{ approved?: unknown }>().catch(() => null);
  if (!body || typeof body.approved !== "boolean") {
    throw new HttpError(400, "approved (boolean) alanı gereklidir.");
  }
  const found = resolveApproval(c.req.param("id"), body.approved);
  return found ? c.json({ ok: true }) : notFound(c, "Bekleyen onay isteği bulunamadı.");
});

// ---- Oturumlu CLI araçları ----

app.get("/cli-tools", async (c) => {
  return c.json({ tools: await getAllAdapterStatuses() });
});

app.get("/cli-tools/:id/models", async (c) => {
  const adapter = getAdapter(c.req.param("id"));
  if (!adapter) {
    return notFound(c, "Oturumlu araç bulunamadı.");
  }
  const models = adapter.listModels ? await adapter.listModels() : [];
  return c.json({ models });
});

app.post("/cli-tools/compare", async (c) => {
  const body = await c.req
    .json<{ prompt?: unknown; toolIds?: unknown; workspaceDir?: unknown }>()
    .catch(() => null);
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) {
    throw new HttpError(400, "Görev metni boş olamaz.");
  }
  if (!Array.isArray(body?.toolIds) || body.toolIds.length !== 2) {
    throw new HttpError(400, "Karşılaştırma için iki araç seçilmelidir.");
  }

  const adapters = body.toolIds.map((id) => {
    const adapter = typeof id === "string" ? getAdapter(id) : null;
    if (!adapter) {
      throw new HttpError(400, `Oturumlu araç bulunamadı: ${String(id)}`);
    }
    return adapter;
  });

  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : process.cwd();

  return streamSSE(c, async (stream) => {
    const send = (payload: Record<string, unknown>) =>
      stream.writeSSE({ data: JSON.stringify(payload) });

    await Promise.all(
      adapters.map(async (adapter) => {
        const startedAt = Date.now();
        try {
          for await (const event of adapter.run({
            prompt,
            workspaceDir,
            signal: c.req.raw.signal,
          })) {
            if (event.type === "delta") {
              await send({ type: "tool_delta", toolId: adapter.id, text: event.text });
            } else if (event.type === "done") {
              await send({
                type: "tool_done",
                toolId: adapter.id,
                exitCode: event.exitCode,
                output: event.output,
                durationMs: Date.now() - startedAt,
              });
            } else if (event.type === "error") {
              await send({
                type: "tool_error",
                toolId: adapter.id,
                message: event.message,
                durationMs: Date.now() - startedAt,
              });
            }
          }
        } catch (error) {
          if (c.req.raw.signal.aborted) {
            return;
          }
          await send({
            type: "tool_error",
            toolId: adapter.id,
            message: error instanceof Error ? error.message : "Bilinmeyen hata.",
            durationMs: Date.now() - startedAt,
          });
        }
      }),
    );

    if (!c.req.raw.signal.aborted) {
      await send({ type: "compare_done" });
    }
  });
});

app.post("/cli-tools/:id/run", async (c) => {
  const adapter = getAdapter(c.req.param("id"));
  if (!adapter) {
    return notFound(c, "Oturumlu araç bulunamadı.");
  }

  const body = await c.req.json<{ prompt?: unknown; workspaceDir?: unknown }>().catch(() => null);
  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) {
    throw new HttpError(400, "Görev metni boş olamaz.");
  }
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : process.cwd();

  return streamSSE(c, async (stream) => {
    const send = (payload: Record<string, unknown>) =>
      stream.writeSSE({ data: JSON.stringify(payload) });

    try {
      for await (const event of adapter.run({
        prompt,
        workspaceDir,
        signal: c.req.raw.signal,
      })) {
        await send(event);
      }
    } catch (error) {
      if (c.req.raw.signal.aborted) {
        return;
      }
      const message = error instanceof Error ? error.message : "Bilinmeyen hata.";
      await send({ type: "error", message });
    }
  });
});

// ---- Sohbetler ----

app.get("/workflows", (c) => {
  return c.json({ workflows: listWorkflows(db) });
});

app.get("/workflows/:id", (c) => {
  const workflow = getWorkflow(db, c.req.param("id"));
  return workflow ? c.json({ workflow }) : notFound(c, "İş akışı bulunamadı.");
});

app.post("/workflows", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçersiz istek gövdesi.");
  }
  const workflow = createWorkflow(db, body);
  return c.json({ workflow }, 201);
});

app.put("/workflows/:id", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçersiz istek gövdesi.");
  }
  const workflow = updateWorkflow(db, c.req.param("id"), body);
  return workflow ? c.json({ workflow }) : notFound(c, "İş akışı bulunamadı.");
});

app.delete("/workflows/:id", (c) => {
  const removed = deleteWorkflow(db, c.req.param("id"));
  return removed ? c.json({ ok: true }) : notFound(c, "İş akışı bulunamadı.");
});

app.post("/workflows/:id/run", async (c) => {
  const workflow = getWorkflow(db, c.req.param("id"));
  if (!workflow) {
    return notFound(c, "İş akışı bulunamadı.");
  }

  const body = await c.req
    .json<{
      input?: unknown;
      workspaceDir?: unknown;
      fallbackProviderId?: unknown;
      fallbackModel?: unknown;
    }>()
    .catch(() => null);
  const input = typeof body?.input === "string" ? body.input.trim() : "";
  if (!input) {
    throw new HttpError(400, "Görev metni boş olamaz.");
  }
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : process.cwd();

  const fallbackProviderId =
    typeof body?.fallbackProviderId === "string" && body.fallbackProviderId.trim()
      ? body.fallbackProviderId.trim()
      : null;
  const fallbackModelName =
    typeof body?.fallbackModel === "string" && body.fallbackModel.trim()
      ? body.fallbackModel.trim()
      : null;
  const fallbackModel =
    fallbackProviderId && fallbackModelName
      ? { providerId: fallbackProviderId, model: fallbackModelName }
      : null;

  return streamSSE(c, async (stream) => {
    const send = (payload: Record<string, unknown>) =>
      stream.writeSSE({ data: JSON.stringify(payload) });

    const runner = workflow.mode === "team" ? runTeamWorkflow : runSequentialWorkflow;
    await runner(
      db,
      workflow,
      {
        input,
        workspaceDir,
        signal: c.req.raw.signal,
        fallbackModel,
      },
      async (event) => {
        await send(event as unknown as Record<string, unknown>);
      },
    );
  });
});

app.get("/workflow-runs", (c) => {
  return c.json({ runs: listWorkflowRuns(db) });
});

app.get("/workflow-runs/:id", (c) => {
  const detail = getWorkflowRun(db, c.req.param("id"));
  return detail ? c.json(detail) : notFound(c, "Akış kaydı bulunamadı.");
});

app.post("/workflow-runs/:id/cancel", (c) => {
  const ok = cancelWorkflowRun(db, c.req.param("id"));
  return ok ? c.json({ ok: true }) : notFound(c, "Akış kaydı bulunamadı.");
});

// ---- Yetenek belleği, değerlendirmeler ve preset'ler ----

app.get("/capabilities", (c) => {
  const domainParam = c.req.query("domain");
  const domain = domainParam && isTaskDomain(domainParam) ? domainParam : undefined;
  return c.json({
    profiles: listCapabilityProfiles(db, domain),
    domains: TASK_DOMAINS,
    domainLabels: DOMAIN_LABELS,
  });
});

app.put("/capabilities", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçersiz istek gövdesi.");
  }
  const targetType = body.targetType;
  if (targetType !== "agent" && targetType !== "model" && targetType !== "cli") {
    throw new HttpError(400, "Geçersiz targetType (agent | model | cli).");
  }
  const targetId = typeof body.targetId === "string" ? body.targetId.trim() : "";
  const label = typeof body.label === "string" ? body.label.trim() : targetId;
  if (!targetId || !isTaskDomain(body.domain)) {
    throw new HttpError(400, "targetId ve geçerli domain gereklidir.");
  }
  const profile = upsertCapabilityProfile(db, {
    targetType: targetType as CapabilityTargetType,
    targetId,
    model: typeof body.model === "string" ? body.model : "",
    label,
    domain: body.domain,
    score: typeof body.score === "number" ? body.score : undefined,
    managerNotes: typeof body.managerNotes === "string" ? body.managerNotes : undefined,
  });
  return c.json({ profile });
});

app.get("/evaluations", (c) => {
  return c.json({ evaluations: listEvaluations(db) });
});

app.post("/evaluations/:id/rate", async (c) => {
  const body = await c.req.json<{ rating?: unknown }>().catch(() => null);
  if (!body || (body.rating !== 1 && body.rating !== -1)) {
    throw new HttpError(400, "rating değeri 1 veya -1 olmalıdır.");
  }
  const updated = rateEvaluation(db, c.req.param("id"), body.rating);
  return updated ? c.json(updated) : notFound(c, "Değerlendirme kaydı bulunamadı.");
});

app.get("/presets", (c) => {
  return c.json({ presets: listPresets(db) });
});

app.post("/presets", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçersiz istek gövdesi.");
  }
  return c.json({ preset: createPreset(db, body) }, 201);
});

app.delete("/presets/:id", (c) => {
  const removed = deletePreset(db, c.req.param("id"));
  return removed ? c.json({ ok: true }) : notFound(c, "Preset bulunamadı.");
});

// ---- Otonom Yönetici (Orchestrator) ----

app.get("/orchestrator/inventory", async (c) => {
  return c.json(await buildInventory(db));
});

app.post("/orchestrator/plan", async (c) => {
  const body = await c.req
    .json<{ task?: unknown; workspaceDir?: unknown; presetId?: unknown }>()
    .catch(() => null);
  const task = typeof body?.task === "string" ? body.task.trim() : "";
  if (!task) {
    throw new HttpError(400, "Görev metni boş olamaz.");
  }
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : process.cwd();
  const presetId =
    typeof body?.presetId === "string" && body.presetId.trim() ? body.presetId.trim() : null;

  try {
    const result = await planOrchestration(db, { task, workspaceDir, presetId });
    return c.json(result);
  } catch (error) {
    throw new HttpError(
      400,
      error instanceof Error ? error.message : "Yönetici planı oluşturulamadı.",
    );
  }
});

app.post("/orchestrator/execute", async (c) => {
  const body = await c.req
    .json<{
      task?: unknown;
      workspaceDir?: unknown;
      presetId?: unknown;
      plan?: OrchestratorPlan;
    }>()
    .catch(() => null);

  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : process.cwd();

  let plan = body?.plan ?? null;
  if (!plan) {
    const task = typeof body?.task === "string" ? body.task.trim() : "";
    if (!task) {
      throw new HttpError(400, "Görev metni veya yürütülecek plan gereklidir.");
    }
    const presetId =
      typeof body?.presetId === "string" && body.presetId.trim() ? body.presetId.trim() : null;
    try {
      plan = (await planOrchestration(db, { task, workspaceDir, presetId })).plan;
    } catch (error) {
      throw new HttpError(
        400,
        error instanceof Error ? error.message : "Yönetici planı oluşturulamadı.",
      );
    }
  }

  return streamSSE(c, async (stream) => {
    const send = (payload: Record<string, unknown>) =>
      stream.writeSSE({ data: JSON.stringify(payload) });

    await executeOrchestration(
      db,
      { plan, workspaceDir, signal: c.req.raw.signal },
      async (event) => {
        await send(event as unknown as Record<string, unknown>);
      },
    );
  });
});

app.get("/chats", (c) => {
  return c.json({ chats: listChats(db) });
});

app.post("/chats", async (c) => {
  const body = await c.req.json<{ title?: string }>().catch(() => ({} as { title?: string }));
  return c.json({ chat: createChat(db, body.title) }, 201);
});

app.get("/chats/:id/messages", (c) => {
  const chatId = c.req.param("id");
  if (!chatExists(db, chatId)) {
    return notFound(c, "Sohbet bulunamadı.");
  }
  return c.json({ messages: listMessages(db, chatId) });
});

type SendBody = {
  content?: unknown;
  providerId?: unknown;
  model?: unknown;
  agentId?: unknown;
  cliToolId?: unknown;
  cliModel?: unknown;
  workspaceDir?: unknown;
};

const MAX_TOOL_ROUNDS = 8;

app.post("/chats/:id/messages", async (c) => {
  const chatId = c.req.param("id");
  if (!chatExists(db, chatId)) {
    return notFound(c, "Sohbet bulunamadı.");
  }

  const body = (await c.req.json<SendBody>().catch(() => null)) as SendBody | null;
  const content = typeof body?.content === "string" ? body.content.trim() : "";
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : process.cwd();

  if (!content) {
    throw new HttpError(400, "Mesaj boş olamaz.");
  }

  const cliToolId =
    typeof body?.cliToolId === "string" && body.cliToolId.trim() ? body.cliToolId.trim() : null;

  if (cliToolId) {
    const adapter = getAdapter(cliToolId);
    if (!adapter) {
      throw new HttpError(400, "Seçilen oturumlu araç bulunamadı.");
    }
    const cliModel =
      typeof body?.cliModel === "string" && body.cliModel.trim() ? body.cliModel.trim() : null;

    const label = cliModel ? `${adapter.name} · ${cliModel}` : `${adapter.name} (oturumlu)`;
    appendMessage(db, chatId, "user", content, null);
    touchChat(db, chatId, null, label, content, null);

    return streamSSE(c, async (stream) => {
      const send = (payload: Record<string, unknown>) =>
        stream.writeSSE({ data: JSON.stringify(payload) });

      let answer = "";
      try {
        for await (const event of adapter.run({
          prompt: content,
          workspaceDir,
          model: cliModel,
          signal: c.req.raw.signal,
        })) {
          if (event.type === "delta") {
            answer += event.text;
            await send({ type: "delta", text: event.text });
          } else if (event.type === "error") {
            await send({ type: "error", message: event.message });
            return;
          }
        }

        const saved = appendMessage(db, chatId, "assistant", answer.trim() || "(Çıktı yok)", label);
        touchChat(db, chatId, null, label, undefined, null);
        await send({ type: "done", message: saved });
      } catch (error) {
        if (c.req.raw.signal.aborted) {
          return;
        }
        const message = error instanceof Error ? error.message : "Bilinmeyen hata.";
        await send({ type: "error", message });
      }
    });
  }

  const agentId = typeof body?.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : null;
  const agent = agentId ? getAgent(db, agentId) : null;
  if (agentId && !agent) {
    throw new HttpError(400, "Seçilen ajan bulunamadı.");
  }

  const providerId =
    (typeof body?.providerId === "string" && body.providerId.trim()) || agent?.providerId || "";
  const model = (typeof body?.model === "string" && body.model.trim()) || agent?.model || "";

  if (!providerId || !model) {
    throw new HttpError(400, "Sağlayıcı ve model seçilmelidir.");
  }

  const provider = getProviderRecord(db, providerId);
  if (!provider) {
    throw new HttpError(400, "Seçilen sağlayıcı bulunamadı.");
  }

  appendMessage(db, chatId, "user", content, null);
  touchChat(db, chatId, providerId, model, content, agent?.id ?? null);

  const history: ChatTurn[] = [];
  if (agent?.systemPrompt) {
    history.push({ role: "system", content: agent.systemPrompt });
  }
  for (const message of listMessages(db, chatId)) {
    history.push({ role: message.role, content: message.content });
  }

  const allowedTools = new Set<ToolName>(agent?.tools ?? []);
  const toolDefs = getToolDefinitions(Array.from(allowedTools));

  return streamSSE(c, async (stream) => {
    const send = (payload: Record<string, unknown>) =>
      stream.writeSSE({ data: JSON.stringify(payload) });

    let fullAnswer = "";
    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        let roundText = "";
        const toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];

        const generator = streamCompletion(
          provider,
          model,
          history,
          c.req.raw.signal,
          toolDefs.length > 0 ? toolDefs : undefined,
        );

        for await (const chunk of generator) {
          if (chunk.type === "delta") {
            roundText += chunk.text;
            fullAnswer += chunk.text;
            await send({ type: "delta", text: chunk.text });
          } else if (chunk.type === "tool_call") {
            toolCalls.push(chunk.call);
          }
        }

        if (toolCalls.length === 0) {
          break;
        }

        history.push({
          role: "assistant",
          content: roundText,
          tool_calls: toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: JSON.stringify(tc.args) },
          })),
        });

        for (const tc of toolCalls) {
          await send({ type: "tool_call", id: tc.id, name: tc.name, args: tc.args });

          let result: { ok: boolean; output: string };
          if (!allowedTools.has(tc.name as ToolName)) {
            result = { ok: false, output: `Bu ajanın "${tc.name}" aracını kullanma izni yok.` };
          } else if (isRiskyTool(tc.name as ToolName)) {
            const toolName = tc.name as ToolName;
            const approval = requestApproval({
              chatId,
              toolName,
              args: tc.args,
              signal: c.req.raw.signal,
            });
            await send({
              type: "approval_required",
              approvalId: approval.id,
              toolName,
              args: tc.args,
              summary: describeApproval(toolName, tc.args),
            });
            const approved = await approval.promise;
            if (c.req.raw.signal.aborted) {
              return;
            }
            if (!approved) {
              result = { ok: false, output: "Kullanıcı bu işlemi reddetti." };
            } else {
              result = await executeTool(toolName, tc.args, workspaceDir);
            }
          } else {
            result = await executeTool(tc.name as ToolName, tc.args, workspaceDir);
          }

          await send({
            type: "tool_result",
            id: tc.id,
            name: tc.name,
            ok: result.ok,
            output: result.output,
          });

          history.push({
            role: "tool",
            tool_call_id: tc.id,
            name: tc.name,
            content: result.output,
          });
        }
      }

      const authorLabel = agent ? `${agent.name} · ${model}` : model;
      const saved = appendMessage(db, chatId, "assistant", fullAnswer, authorLabel);
      touchChat(db, chatId, providerId, model, undefined, agent?.id ?? null);
      await send({ type: "done", message: saved });
    } catch (error) {
      if (c.req.raw.signal.aborted) {
        return;
      }
      const message = error instanceof Error ? error.message : "Bilinmeyen hata.";
      await send({ type: "error", message });
    }
  });
});

const server = serve(
  {
    fetch: app.fetch,
    hostname: host,
    port,
  },
  (info) => {
    console.log(`Arka uç hazır: http://${info.address}:${info.port}`);
  },
);

function shutdown() {
  server.close();
  db.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
