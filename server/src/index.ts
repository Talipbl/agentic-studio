import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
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
import { executeTool, getToolDefinitions, isRiskyTool, type ToolExecutionResult } from "./tools.ts";
import {
  assertLinkableAttachments,
  linkAttachmentsToMessage,
  loadAttachmentData,
  loadChatImages,
  saveImageAttachment,
  type ChatImage,
} from "./attachments.ts";
import {
  approveInboxItem,
  createInboxItem,
  deleteInboxItem,
  getInboxCountsByAgent,
  getInboxItem,
  listInboxItems,
  updateInboxItemStatus,
  type RoleInboxPriority,
  type RoleInboxStatus,
} from "./employees.ts";
import {
  createJobRunner,
  enqueueJob,
  getJob,
  getJobStats,
  listJobs,
  recoverStaleJobs,
  retryJob,
  subscribeJobProgress,
  type JobStatus,
} from "./job-queue.ts";
import {
  compileSingleHook,
  dispatchHook,
  getHooksOverview,
  resolveUserHooksRoot,
  runCommandHook,
  runPostToolHooks,
  runPreToolHooks,
  saveHooksFile,
  type HookDefinition,
  type HookEventName,
  type HookScope,
} from "./hooks/index.ts";
import {
  describeApproval,
  initApprovalsStore,
  listPendingApprovals,
  requestApproval,
  resolveApproval,
} from "./approvals.ts";
import {
  answerQuestion,
  askUser,
  cancelQuestion,
  initQuestionsStore,
  listPendingQuestions,
} from "./questions.ts";
import {
  buildAssistantContextBlock,
  checkDueRecurringTasks,
  createCalendarSource,
  createManualCalendarEvent,
  createNote,
  createRecurringTask,
  createTodo,
  deleteCalendarEvent,
  deleteCalendarSource,
  deleteNote,
  deleteRecurringTask,
  deleteTodo,
  listCalendarSources,
  listNotes,
  listRecurringTasks,
  listTodos,
  listUpcomingEvents,
  parseAssistantActions,
  runRecurringTaskNow,
  syncCalendarSource,
  toggleTodo,
  updateNote,
  updateRecurringTask,
  updateTodo,
} from "./assistant.ts";
import {
  clearNotifications,
  createNotification,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  subscribeNotifications,
} from "./notifications.ts";
import { formatFriendlyError } from "./errors.ts";
import {
  clearCommandLogs,
  getSandboxMode,
  listCommandLogs,
  recordCommandLog,
  setSandboxMode,
  type SandboxMode,
} from "./security.ts";
import {
  buildChatMarkdown,
  buildStudioTaskMarkdown,
  buildWorkflowMarkdown,
  buildWorkflowRunMarkdown,
  suggestMarkdownFilename,
  writeMarkdownFile,
  writeMarkdownToPath,
  writeVersionedMarkdownFile,
} from "./export.ts";
import {
  getAdapter,
  getAllAdapterStatuses,
  setAllCliToolModelsEnabled,
  setCliToolModelEnabled,
  syncCliToolModels,
} from "./cli-adapters/registry.ts";
import {
  addProjectDecision,
  createProject,
  deleteProject,
  deleteProjectDecision,
  ensureProjectForWorkspace,
  getProject,
  listProjectDecisions,
  listProjects,
  syncSessionWorkspaceProjects,
  updateProject,
} from "./projects.ts";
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
} from "./workflow-runner.ts";
import {
  listWorkflowRunCheckpoints,
  runWorkflowWithLangGraph,
} from "./graphs/workflow-graph.ts";
import { listOrchestrationRunCheckpoints } from "./graphs/orchestrator-graph.ts";
import {
  findInterruptedRunByApprovalId,
  listInterruptedOrchestrationRuns,
  listPersistedPendingApprovals,
  recoverStaleRunningOrchestrationRuns,
} from "./graphs/hitl-store.ts";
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
  cancelOrchestrationStep,
  executeSingleNode,
  getActiveRunTelemetry,
  planIntervention,
  planOrchestration,
  sendMessageToActiveRun,
  type ExistingGridAgent,
  type OrchestratorPlan,
  type PriorStepContext,
} from "./orchestrator.ts";
import {
  cancelDetachedRun,
  getDetachedRunRecord,
  getLatestSessionRunRecord,
  listActiveDetachedRuns,
  startDetachedOrchestration,
  startDetachedOrchestrationResume,
  subscribeToDetachedRun,
  toRunSummary,
  type DetachedRunRecord,
} from "./run-bus.ts";
import {
  deleteStudioSession,
  getStudioSession,
  listStudioSessions,
  upsertStudioSessionSnapshot,
  type StudioSessionSnapshot,
} from "./studio-sessions.ts";
import { getOrchestratorSettings, setOrchestratorSettings } from "./settings.ts";
import { pickWorkspaceFolder } from "./folder-picker.ts";
import {
  buildGroundingContext,
  deleteRagIndex,
  findRagIndexByRoot,
  getRagIndex,
  indexFolder,
  listRagIndexes,
  recordMemoryItem,
  searchMemory,
  searchRagIndex,
} from "./rag.ts";
import {
  RAG_SIDECAR_URL,
  checkAndRecoverRagSidecar,
  ensureRagSidecar,
  getRagSidecarHealth,
  setSidecarAlertHandler,
  stopRagSidecar,
} from "./rag-sidecar.ts";
import {
  buildOpsSummary,
  listOrchestrationRunHistory,
  listRunSpans,
  logStructured,
  recordSpan,
} from "./telemetry.ts";
import { SpanKind as OtelSpanKind, SpanStatusCode } from "@opentelemetry/api";
import {
  getOtelStatus,
  initOpenTelemetry,
  shutdownOpenTelemetry,
  withOtelSpan,
} from "./otel.ts";
import { listOtelTraces } from "./otel-trace-store.ts";
import { startEmbeddedOtlpReceiver, stopEmbeddedOtlpReceiver } from "./otel-receiver.ts";

const host = process.env.MAR_HOST ?? "127.0.0.1";
const port = Number(process.env.MAR_PORT ?? "47821");
const dbPath = resolveDatabasePath();
// Kullanıcı klasör seçmediyse ajanlar hiçbir zaman uygulamanın kendi repo köküne (process.cwd()) düşmesin
const scratchWorkspaceDir = join(dirname(dbPath), "scratch-workspace");
function resolveSafeFallbackWorkspaceDir(): string {
  mkdirSync(scratchWorkspaceDir, { recursive: true });
  return scratchWorkspaceDir;
}
const db = openDatabase(dbPath);
seedDefaultAgents(db);
seedDefaultWorkflows(db);
seedDefaultPresets(db);

const otelDisabled = process.env.MAR_OTEL_ENABLED?.trim() === "0";
const customOtlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
if (!otelDisabled && !customOtlpEndpoint) {
  void startEmbeddedOtlpReceiver().then((receiver) => {
    const otelStatus = initOpenTelemetry({
      enabled: true,
      endpoint: receiver.endpoint,
      receiverMode: receiver.started ? "embedded" : receiver.externalDetected ? "external" : "embedded",
    });
    logStructured({
      level: "info",
      event: "otel_initialized",
      meta: {
        endpoint: otelStatus.endpoint,
        serviceName: otelStatus.serviceName,
        receiverMode: otelStatus.receiverMode,
      },
    });
  });
} else {
  const otelStatus = initOpenTelemetry();
  if (otelStatus.enabled) {
    logStructured({
      level: "info",
      event: "otel_initialized",
      meta: {
        endpoint: otelStatus.endpoint,
        serviceName: otelStatus.serviceName,
        receiverMode: otelStatus.receiverMode,
      },
    });
  }
}

const restoredApprovals = initApprovalsStore(db);
// Yeniden başlatmadan önce açık kalan sorular artık yanıtlanamaz; expired olarak kapatılır.
initQuestionsStore(db);
const recoveredRunIds = recoverStaleRunningOrchestrationRuns(db);
if (restoredApprovals.length > 0 || recoveredRunIds.length > 0) {
  logStructured({
    level: "info",
    event: "startup_recovery",
    meta: {
      restoredApprovals: restoredApprovals.length,
      recoveredInterruptedRuns: recoveredRunIds.length,
    },
  });
}

setSidecarAlertHandler((ev) => {
  logStructured({
    level: ev.kind === "down" ? "warn" : "info",
    event: ev.kind === "down" ? "rag_sidecar_down" : "rag_sidecar_recovered",
    message: ev.message,
  });
  try {
    createNotification(db, {
      kind: ev.kind === "down" ? "error" : "info",
      title: ev.kind === "down" ? "RAG yan servisi kesildi" : "RAG yan servisi kurtarıldı",
      body: ev.message,
      sourceType: "rag_sidecar",
      sourceId: null,
    });
  } catch {
    // yoksay
  }
});

const app = new Hono();

function startSseKeepalive(
  stream: { write: (input: string) => Promise<unknown> },
  signal: AbortSignal,
  intervalMs = 15_000,
): () => void {
  const timer = setInterval(() => {
    if (signal.aborted) {
      clearInterval(timer);
      return;
    }
    void stream.write(": keepalive\n\n").catch(() => {
      clearInterval(timer);
    });
  }, intervalMs);
  const onAbort = () => clearInterval(timer);
  signal.addEventListener("abort", onAbort, { once: true });
  return () => {
    clearInterval(timer);
    signal.removeEventListener("abort", onAbort);
  };
}

const extraOrigins = (process.env.MAR_CORS_ORIGINS ?? "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean);

app.use(
  "*",
  cors({
    origin: [
      "http://localhost:1420",
      "http://127.0.0.1:1420",
      "https://tauri.localhost",
      "http://tauri.localhost",
      "tauri://localhost",
      ...extraOrigins,
    ],
  }),
);

// Yoklama ve sağlık uçları iz listesini doldurmasın diye izlenmez.
const UNTRACED_PATH_PREFIXES = ["/health", "/ops/", "/orchestrator/runs/interrupted"];

app.use("*", async (c, next) => {
  if (UNTRACED_PATH_PREFIXES.some((prefix) => c.req.path.startsWith(prefix))) {
    await next();
    return;
  }
  await withOtelSpan(
    `HTTP ${c.req.method} ${c.req.path}`,
    {
      "http.request.method": c.req.method,
      "url.path": c.req.path,
    },
    async (span) => {
      await next();
      if (span) {
        const status = c.res.status;
        span.setAttribute("http.response.status_code", status);
        c.header("X-Trace-Id", span.spanContext().traceId);
        if (status >= 500) {
          span.setStatus({ code: SpanStatusCode.ERROR, message: `HTTP ${status}` });
        }
      }
    },
    OtelSpanKind.SERVER,
  );
});

app.onError((error, c) => {
  const friendly = formatFriendlyError(error);
  if (error instanceof HttpError) {
    return c.json(
      {
        error: `${friendly.title}: ${friendly.message}`,
        code: friendly.code,
        title: friendly.title,
        nextStep: friendly.nextStep,
      },
      error.status as 400 | 404 | 502,
    );
  }
  logStructured({
    level: "error",
    event: "unhandled_http_error",
    message: error instanceof Error ? error.message : String(error),
    meta: { path: c.req.path, method: c.req.method, code: friendly.code },
  });
  return c.json(
    {
      error: `${friendly.title}: ${friendly.message}`,
      code: friendly.code,
      title: friendly.title,
      nextStep: friendly.nextStep,
    },
    500,
  );
});

function notFound(c: Context, message: string) {
  return c.json({ error: message }, 404);
}

app.get("/health", async (c) => {
  const rag = await getRagSidecarHealth();
  return c.json({
    status: "hazir",
    service: "agentic-studio",
    database: true,
    dbPath,
    tables: listTables(db),
    rag: {
      sidecar: rag.reachable,
      engine: rag.reachable ? rag.engine ?? "llamaindex-chroma" : "sqlite-fts",
      embedding: rag.reachable ? rag.embedding ?? "all-MiniLM-L6-v2" : "local",
    },
  });
});

// ---- Operasyon ve Gözlemlenebilirlik (Dilim 1) ----

app.get("/ops/summary", async (c) => {
  const rag = await getRagSidecarHealth();
  const activeRuns = listActiveDetachedRuns();
  const interrupted = listInterruptedOrchestrationRuns(db, 30);
  const jobQueue = getJobStats(db);
  const summary = buildOpsSummary(db, {
    activeRuns: activeRuns.length + jobQueue.running,
    queueDepth: interrupted.length + jobQueue.queued,
    sidecar: {
      reachable: rag.reachable,
      engine: rag.reachable ? rag.engine ?? "llamaindex-chroma" : "sqlite-fts",
      embedding: rag.reachable ? rag.embedding ?? "all-MiniLM-L6-v2" : "local",
    },
  });
  return c.json({
    ...summary,
    activeRunDetails: activeRuns,
    interruptedCount: interrupted.length,
    jobQueue,
  });
});

// ---- Arka Plan İş Kuyruğu ve AI Çalışanları (Dilim 4) ----

recoverStaleJobs(db);
const jobRunner = createJobRunner(db, {
  rag_index: async (job, report) => {
    const rootPath = String(job.payload.rootPath ?? "").trim();
    const label = typeof job.payload.label === "string" ? job.payload.label : undefined;
    if (!rootPath) throw new Error("İndekslenecek klasör yolu eksik.");
    report({ phase: "indexing", progress: 15, message: `İndeksleniyor: ${rootPath}` });
    const index = await indexFolder(db, { rootPath, label });
    report({ phase: "indexed", progress: 95, message: `${index.fileCount} dosya, ${index.chunkCount} parça.` });
    return { index };
  },
  employee_task: async (job, report) => {
    const inboxItemId = String(job.payload.inboxItemId ?? "").trim();
    if (!inboxItemId) throw new Error("inboxItemId eksik.");
    const item = getInboxItem(db, inboxItemId);
    if (!item) throw new Error("İş kutusu öğesi bulunamadı.");
    if (item.status === "needs_approval") {
      return { skipped: true, reason: "needs_approval" };
    }
    updateInboxItemStatus(db, inboxItemId, "in_progress", { jobId: job.id });
    report({ phase: "running", progress: 50, message: `Ajan görevi işleniyor: ${item.title}` });
    updateInboxItemStatus(db, inboxItemId, "completed", {
      jobId: job.id,
      output: `Kuyruk işi tamamlandı (${new Date().toLocaleTimeString("tr-TR")}).`,
    });
    return { inboxItemId, status: "completed" };
  },
  workflow_run: async (job, report) => {
    const workflowId = String(job.payload.workflowId ?? "").trim();
    if (!workflowId) throw new Error("workflowId eksik.");
    report({ phase: "queued", progress: 50, message: `İş akışı tetiklendi: ${workflowId}` });
    return { workflowId, triggeredAt: new Date().toISOString() };
  },
});

app.get("/jobs", (c) => {
  const status = c.req.query("status") as JobStatus | undefined;
  const kind = c.req.query("kind") || undefined;
  const limit = Number(c.req.query("limit") ?? "50");
  return c.json({
    jobs: listJobs(db, { status, kind, limit: Number.isFinite(limit) ? limit : 50 }),
    stats: getJobStats(db),
  });
});

app.get("/jobs/:id", (c) => {
  const job = getJob(db, c.req.param("id"));
  return job ? c.json({ job }) : notFound(c, "İş bulunamadı.");
});

app.post("/jobs/:id/retry", (c) => {
  const job = retryJob(db, c.req.param("id"));
  if (!job) return notFound(c, "İş bulunamadı.");
  jobRunner.trigger();
  return c.json({ job });
});

app.get("/jobs/:id/events", (c) => {
  const jobId = c.req.param("id");
  const existing = getJob(db, jobId);
  if (!existing) return notFound(c, "İş bulunamadı.");

  return streamSSE(c, async (stream) => {
    await stream.writeSSE({
      data: JSON.stringify({
        jobId,
        phase: existing.status,
        done: existing.status === "completed" || existing.status === "failed",
        result: existing.result,
        error: existing.error ?? undefined,
      }),
    });
    if (existing.status === "completed" || existing.status === "failed") {
      return;
    }
    await new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        unsub();
        resolve();
      };
      const unsub = subscribeJobProgress(jobId, (event) => {
        void stream.writeSSE({ data: JSON.stringify(event) }).then(() => {
          if (event.done) done();
        });
      });
      stream.onAbort(done);
    });
  });
});

app.get("/employees/inbox", (c) => {
  const agentId = c.req.query("agentId") || undefined;
  const status = (c.req.query("status") || undefined) as RoleInboxStatus | undefined;
  const limit = Number(c.req.query("limit") ?? "100");
  return c.json({
    items: listInboxItems(db, { agentId, status, limit: Number.isFinite(limit) ? limit : 100 }),
    countsByAgent: getInboxCountsByAgent(db),
  });
});

app.post("/employees/inbox", async (c) => {
  const body = await c.req
    .json<{
      agentId?: unknown;
      title?: unknown;
      description?: unknown;
      priority?: unknown;
      workflowId?: unknown;
      requiresApproval?: unknown;
      enqueue?: unknown;
    }>()
    .catch(() => null);
  const item = createInboxItem(db, {
    agentId: typeof body?.agentId === "string" ? body.agentId : "",
    title: typeof body?.title === "string" ? body.title : "",
    description: typeof body?.description === "string" ? body.description : "",
    priority: (typeof body?.priority === "string" ? body.priority : "normal") as RoleInboxPriority,
    workflowId: typeof body?.workflowId === "string" && body.workflowId.trim() ? body.workflowId.trim() : null,
    requiresApproval: Boolean(body?.requiresApproval),
  });
  let job = null;
  if (body?.enqueue === true && item.status === "pending") {
    job = enqueueJob(db, {
      kind: "employee_task",
      payload: { inboxItemId: item.id, agentId: item.agentId },
    });
    jobRunner.trigger();
  }
  return c.json({ item, job }, 201);
});

app.post("/employees/inbox/:id/approve", async (c) => {
  const body = await c.req.json<{ approved?: unknown; enqueue?: unknown }>().catch(() => null);
  const approved = body?.approved !== false;
  const item = approveInboxItem(db, c.req.param("id"), approved);
  if (!item) return notFound(c, "İş kutusu öğesi bulunamadı.");
  let job = null;
  if (approved && body?.enqueue !== false) {
    job = enqueueJob(db, {
      kind: "employee_task",
      payload: { inboxItemId: item.id, agentId: item.agentId },
    });
    jobRunner.trigger();
  }
  return c.json({ item, job });
});

app.patch("/employees/inbox/:id", async (c) => {
  const body = await c.req
    .json<{ status?: unknown; output?: unknown; error?: unknown }>()
    .catch(() => null);
  const status = typeof body?.status === "string" ? (body.status as RoleInboxStatus) : null;
  if (!status) throw new HttpError(400, "Durum (status) gereklidir.");
  const item = updateInboxItemStatus(db, c.req.param("id"), status, {
    output: typeof body?.output === "string" ? body.output : null,
    error: typeof body?.error === "string" ? body.error : null,
  });
  return item ? c.json({ item }) : notFound(c, "İş kutusu öğesi bulunamadı.");
});

app.delete("/employees/inbox/:id", (c) => {
  return deleteInboxItem(db, c.req.param("id"))
    ? c.json({ ok: true })
    : notFound(c, "İş kutusu öğesi bulunamadı.");
});

app.get("/ops/runs", (c) => {
  const limit = Number(c.req.query("limit") ?? "40");
  return c.json({ runs: listOrchestrationRunHistory(db, Number.isFinite(limit) ? limit : 40) });
});

app.get("/ops/runs/:runId/spans", (c) => {
  const runId = c.req.param("runId");
  return c.json({ runId, spans: listRunSpans(db, runId) });
});

app.get("/ops/otel/traces", (c) => {
  const limit = Number(c.req.query("limit") ?? "30");
  const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 100) : 30;
  return c.json({
    enabled: getOtelStatus().enabled,
    traces: listOtelTraces(safeLimit),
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
  return c.json({ tools: AVAILABLE_TOOLS, defaultWorkspaceDir: "" });
});

app.post("/workspace/pick", async (c) => {
  const body = await c.req.json<{ current?: unknown }>().catch(() => null);
  const current = typeof body?.current === "string" ? body.current.trim() : "";
  try {
    const path = await pickWorkspaceFolder(current || undefined);
    return c.json({ path });
  } catch (error) {
    throw new HttpError(
      500,
      error instanceof Error ? error.message : "Klasör seçici açılamadı.",
    );
  }
});

app.get("/questions/pending", (c) => {
  const chatId = c.req.query("chatId")?.trim() || undefined;
  return c.json({ questions: listPendingQuestions(db, { chatId }) });
});

app.post("/questions/:id/answer", async (c) => {
  const body = await c.req.json<{ optionId?: unknown; text?: unknown }>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçersiz istek gövdesi.");
  }
  const result = answerQuestion(db, c.req.param("id"), body);
  if (!result.ok) {
    throw new HttpError(result.status, result.error);
  }
  return c.json({ ok: true });
});

app.post("/questions/:id/cancel", (c) => {
  const result = cancelQuestion(db, c.req.param("id"));
  if (!result.ok) {
    throw new HttpError(result.status, result.error ?? "Soru iptal edilemedi.");
  }
  return c.json({ ok: true });
});

app.get("/approvals/pending", (c) => {
  const inMemory = listPendingApprovals();
  const persisted = listPersistedPendingApprovals(db);
  const byId = new Map(inMemory.map((item) => [item.id, item]));
  for (const item of persisted) {
    if (!byId.has(item.id)) {
      byId.set(item.id, item);
    }
  }
  return c.json({ approvals: Array.from(byId.values()) });
});

app.post("/approvals/:id", async (c) => {
  const body = await c.req.json<{ approved?: unknown }>().catch(() => null);
  if (!body || typeof body.approved !== "boolean") {
    throw new HttpError(400, "approved (boolean) alanı gereklidir.");
  }
  const approvalId = c.req.param("id");
  const found = resolveApproval(approvalId, body.approved);
  if (found) {
    return c.json({ ok: true });
  }
  // Sunucu yeniden başlatması sonrası bellekte olmayan, SQLite checkpoint'te bekleyen HITL onayı
  const interrupted = findInterruptedRunByApprovalId(db, approvalId);
  if (interrupted) {
    const rec = startDetachedOrchestrationResume(db, interrupted.runId, {
      approved: body.approved,
      notifyOnDone: true,
    });
    if (rec) {
      return c.json({ ok: true, resumedRunId: rec.runId });
    }
  }
  return notFound(c, "Bekleyen onay isteği bulunamadı.");
});

// ---- Oturumlu CLI araçları ----

app.get("/cli-tools", async (c) => {
  return c.json({ tools: await getAllAdapterStatuses(db) });
});

app.get("/cli-tools/:id/models", async (c) => {
  const adapter = getAdapter(c.req.param("id"));
  if (!adapter) {
    return notFound(c, "Oturumlu araç bulunamadı.");
  }
  const models = adapter.listModels ? await adapter.listModels() : [];
  return c.json({ models });
});

app.post("/cli-tools/:id/sync-models", async (c) => {
  const toolId = c.req.param("id");
  const adapter = getAdapter(toolId);
  if (!adapter) {
    return notFound(c, "Oturumlu araç bulunamadı.");
  }
  const allModels = await syncCliToolModels(db, toolId);
  const tools = await getAllAdapterStatuses(db);
  return c.json({ allModels, tools });
});

app.put("/cli-tools/:id/models/:model", async (c) => {
  const toolId = c.req.param("id");
  const model = decodeURIComponent(c.req.param("model"));
  const adapter = getAdapter(toolId);
  if (!adapter) {
    return notFound(c, "Oturumlu araç bulunamadı.");
  }
  const body = await c.req.json<{ enabled?: unknown }>().catch(() => null);
  if (!body || typeof body.enabled !== "boolean") {
    throw new HttpError(400, "enabled (boolean) alanı gereklidir.");
  }
  const allModels = setCliToolModelEnabled(db, toolId, model, body.enabled);
  const tools = await getAllAdapterStatuses(db);
  return c.json({ allModels, tools });
});

app.put("/cli-tools/:id/models", async (c) => {
  const toolId = c.req.param("id");
  const adapter = getAdapter(toolId);
  if (!adapter) {
    return notFound(c, "Oturumlu araç bulunamadı.");
  }
  const body = await c.req.json<{ enabled?: unknown }>().catch(() => null);
  if (!body || typeof body.enabled !== "boolean") {
    throw new HttpError(400, "enabled (boolean) alanı gereklidir.");
  }
  const allModels = setAllCliToolModelsEnabled(db, toolId, body.enabled);
  const tools = await getAllAdapterStatuses(db);
  return c.json({ allModels, tools });
});

// ---- Projeler ve Proje Kararları ----

app.get("/projects", (c) => {
  syncSessionWorkspaceProjects(db);
  return c.json({ projects: listProjects(db) });
});

app.post("/projects/ensure-workspace", async (c) => {
  const body = await c.req.json<{ workspaceDir?: unknown }>().catch(() => null);
  const workspaceDir = typeof body?.workspaceDir === "string" ? body.workspaceDir.trim() : "";
  if (!workspaceDir) {
    throw new HttpError(400, "Çalışma klasörü gereklidir.");
  }
  const result = ensureProjectForWorkspace(db, workspaceDir);
  return c.json(result, result.created ? 201 : 200);
});

app.post("/projects", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçerli JSON gövdesi gereklidir.");
  }
  const project = createProject(db, body);
  return c.json({ project }, 201);
});

app.put("/projects/:id", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçerli JSON gövdesi gereklidir.");
  }
  const project = updateProject(db, c.req.param("id"), body);
  return project ? c.json({ project }) : notFound(c, "Proje bulunamadı.");
});

app.delete("/projects/:id", (c) => {
  return deleteProject(db, c.req.param("id"))
    ? c.json({ ok: true })
    : notFound(c, "Proje bulunamadı.");
});

app.get("/projects/:id/decisions", (c) => {
  const project = getProject(db, c.req.param("id"));
  if (!project) {
    return notFound(c, "Proje bulunamadı.");
  }
  return c.json({ project, decisions: listProjectDecisions(db, project.id) });
});

app.post("/projects/:id/decisions", async (c) => {
  const body = await c.req
    .json<{ title?: unknown; summary?: unknown; sessionId?: unknown }>()
    .catch(() => null);
  const title = typeof body?.title === "string" ? body.title : "Proje Kararı";
  const summary = typeof body?.summary === "string" ? body.summary : "";
  const sessionId = typeof body?.sessionId === "string" ? body.sessionId : null;
  const decision = addProjectDecision(db, c.req.param("id"), { title, summary, sessionId });
  recordMemoryItem(db, {
    kind: "decision",
    sourceId: decision.id,
    projectId: decision.projectId,
    title: decision.title,
    content: decision.summary,
  });
  return c.json({ decision }, 201);
});

app.get("/rag/indexes", (c) => {
  return c.json({ indexes: listRagIndexes(db) });
});

app.get("/rag/indexes/by-root", (c) => {
  const rootPath = c.req.query("path")?.trim() ?? "";
  if (!rootPath) {
    throw new HttpError(400, "Klasör yolu gerekli.");
  }
  return c.json({ index: findRagIndexByRoot(db, rootPath) });
});

app.post("/rag/indexes", async (c) => {
  const body = await c.req.json<{ rootPath?: unknown; label?: unknown }>().catch(() => null);
  const rootPath = typeof body?.rootPath === "string" ? body.rootPath.trim() : "";
  if (!rootPath) {
    throw new HttpError(400, "İndekslenecek klasör seçilmelidir.");
  }
  const label = typeof body?.label === "string" ? body.label : undefined;
  const index = await indexFolder(db, { rootPath, label });
  return c.json({ index }, 201);
});

app.post("/rag/indexes/async", async (c) => {
  const body = await c.req.json<{ rootPath?: unknown; label?: unknown }>().catch(() => null);
  const rootPath = typeof body?.rootPath === "string" ? body.rootPath.trim() : "";
  if (!rootPath) {
    throw new HttpError(400, "İndekslenecek klasör seçilmelidir.");
  }
  const label = typeof body?.label === "string" ? body.label : undefined;
  const job = enqueueJob(db, {
    kind: "rag_index",
    payload: { rootPath, label },
  });
  jobRunner.trigger();
  return c.json({ job }, 202);
});

app.post("/rag/indexes/:id/reindex", async (c) => {
  const existing = getRagIndex(db, c.req.param("id"));
  if (!existing) {
    return notFound(c, "İndeks bulunamadı.");
  }
  const index = await indexFolder(db, { rootPath: existing.rootPath, label: existing.label });
  return c.json({ index });
});

app.delete("/rag/indexes/:id", async (c) => {
  return (await deleteRagIndex(db, c.req.param("id")))
    ? c.json({ ok: true })
    : notFound(c, "İndeks bulunamadı.");
});

app.post("/rag/search", async (c) => {
  const body = await c.req
    .json<{ query?: unknown; indexId?: unknown; rootPath?: unknown; limit?: unknown }>()
    .catch(() => null);
  const query = typeof body?.query === "string" ? body.query.trim() : "";
  if (!query) {
    throw new HttpError(400, "Arama metni boş olamaz.");
  }
  const result = await searchRagIndex(db, {
    query,
    indexId: typeof body?.indexId === "string" ? body.indexId : null,
    rootPath: typeof body?.rootPath === "string" ? body.rootPath : null,
    limit: typeof body?.limit === "number" ? body.limit : 6,
  });
  return c.json(result);
});

app.get("/memory", (c) => {
  const query = c.req.query("q")?.trim() ?? "";
  const projectId = c.req.query("projectId")?.trim() || null;
  return c.json({ items: searchMemory(db, { query: query || "bellek", projectId, limit: 8 }) });
});

// ---- Personal Assistant (Stage 6: RAG-40, RAG-41, RAG-42) ----

app.get("/assistant/notes", (c) => {
  const q = c.req.query("q") ?? "";
  return c.json({ notes: listNotes(db, q || undefined) });
});

app.post("/assistant/notes", async (c) => {
  const body = await c.req
    .json<{ title?: unknown; content?: unknown; tags?: unknown; pinned?: unknown }>()
    .catch(() => null);
  const note = createNote(db, body ?? {});
  return c.json({ note }, 201);
});

app.put("/assistant/notes/:id", async (c) => {
  const body = await c.req
    .json<{ title?: unknown; content?: unknown; tags?: unknown; pinned?: unknown }>()
    .catch(() => null);
  const note = updateNote(db, c.req.param("id"), body ?? {});
  return note ? c.json({ note }) : notFound(c, "Not bulunamadı.");
});

app.delete("/assistant/notes/:id", (c) => {
  const removed = deleteNote(db, c.req.param("id"));
  return removed ? c.json({ ok: true }) : notFound(c, "Not bulunamadı.");
});

app.get("/assistant/todos", (c) => {
  const status = c.req.query("status");
  const filter = status === "open" || status === "done" ? status : "all";
  return c.json({ todos: listTodos(db, filter) });
});

app.post("/assistant/todos", async (c) => {
  const body = await c.req
    .json<{ title?: unknown; notes?: unknown; priority?: unknown; dueAt?: unknown }>()
    .catch(() => null);
  const todo = createTodo(db, body ?? {});
  return c.json({ todo }, 201);
});

app.put("/assistant/todos/:id", async (c) => {
  const body = await c.req
    .json<{ title?: unknown; notes?: unknown; status?: unknown; priority?: unknown; dueAt?: unknown }>()
    .catch(() => null);
  const todo = updateTodo(db, c.req.param("id"), body ?? {});
  return todo ? c.json({ todo }) : notFound(c, "Yapılacak bulunamadı.");
});

app.post("/assistant/todos/:id/toggle", (c) => {
  const todo = toggleTodo(db, c.req.param("id"));
  return todo ? c.json({ todo }) : notFound(c, "Yapılacak bulunamadı.");
});

app.delete("/assistant/todos/:id", (c) => {
  const removed = deleteTodo(db, c.req.param("id"));
  return removed ? c.json({ ok: true }) : notFound(c, "Yapılacak bulunamadı.");
});

app.get("/assistant/recurring", (c) => {
  return c.json({ tasks: listRecurringTasks(db) });
});

app.post("/assistant/recurring", async (c) => {
  const body = await c.req
    .json<{
      title?: unknown;
      description?: unknown;
      schedule?: unknown;
      timeOfDay?: unknown;
      enabled?: unknown;
    }>()
    .catch(() => null);
  const task = createRecurringTask(db, body ?? {});
  return c.json({ task }, 201);
});

app.put("/assistant/recurring/:id", async (c) => {
  const body = await c.req
    .json<{
      title?: unknown;
      description?: unknown;
      schedule?: unknown;
      timeOfDay?: unknown;
      enabled?: unknown;
    }>()
    .catch(() => null);
  const task = updateRecurringTask(db, c.req.param("id"), body ?? {});
  return task ? c.json({ task }) : notFound(c, "Tekrarlayan görev bulunamadı.");
});

app.post("/assistant/recurring/:id/run", (c) => {
  const res = runRecurringTaskNow(db, c.req.param("id"));
  if (res?.jobId) {
    jobRunner.trigger();
  }
  return res ? c.json(res) : notFound(c, "Tekrarlayan görev bulunamadı.");
});

app.delete("/assistant/recurring/:id", (c) => {
  const removed = deleteRecurringTask(db, c.req.param("id"));
  return removed ? c.json({ ok: true }) : notFound(c, "Tekrarlayan görev bulunamadı.");
});

app.get("/assistant/calendar/sources", (c) => {
  return c.json({ sources: listCalendarSources(db) });
});

app.post("/assistant/calendar/sources", async (c) => {
  const body = await c.req
    .json<{ name?: unknown; kind?: unknown; sourceUri?: unknown }>()
    .catch(() => null);
  const result = await createCalendarSource(db, body ?? {});
  return c.json(result, 201);
});

app.post("/assistant/calendar/sources/:id/sync", async (c) => {
  const result = await syncCalendarSource(db, c.req.param("id"));
  return c.json(result);
});

app.delete("/assistant/calendar/sources/:id", (c) => {
  const removed = deleteCalendarSource(db, c.req.param("id"));
  return removed ? c.json({ ok: true }) : notFound(c, "Takvim kaynağı bulunamadı.");
});

app.get("/assistant/calendar/events", (c) => {
  const daysRaw = Number(c.req.query("days") ?? 14);
  const days = Number.isFinite(daysRaw) && daysRaw > 0 ? daysRaw : 14;
  return c.json(listUpcomingEvents(db, { days }));
});

app.post("/assistant/calendar/events", async (c) => {
  const body = await c.req
    .json<{
      sourceId?: unknown;
      title?: unknown;
      description?: unknown;
      location?: unknown;
      startAt?: unknown;
      endAt?: unknown;
      allDay?: unknown;
    }>()
    .catch(() => null);
  const event = createManualCalendarEvent(db, body ?? {});
  return c.json({ event }, 201);
});

app.delete("/assistant/calendar/events/:id", (c) => {
  const removed = deleteCalendarEvent(db, c.req.param("id"));
  return removed ? c.json({ ok: true }) : notFound(c, "Etkinlik bulunamadı.");
});

// ---- Notifications (Stage 6: RAG-43) ----

app.get("/notifications", (c) => {
  const unreadOnly = c.req.query("unread") === "1";
  return c.json({
    notifications: listNotifications(db, { unreadOnly, limit: 60 }),
    pendingApprovals: listPendingApprovals(),
  });
});

app.get("/notifications/stream", (c) => {
  return streamSSE(c, async (stream) => {
    await stream.writeSSE({ data: JSON.stringify({ type: "ready" }) });

    const unsubscribe = subscribeNotifications((notification) => {
      void stream
        .writeSSE({ data: JSON.stringify({ type: "notification", notification }) })
        .catch(() => undefined);
    });

    const keepAlive = setInterval(() => {
      void stream.writeSSE({ data: JSON.stringify({ type: "ping" }) }).catch(() => undefined);
    }, 25_000);

    await new Promise<void>((resolve) => {
      c.req.raw.signal.addEventListener("abort", () => resolve(), { once: true });
    });

    clearInterval(keepAlive);
    unsubscribe();
  });
});

app.post("/notifications/:id/read", (c) => {
  const ok = markNotificationRead(db, c.req.param("id"));
  return ok ? c.json({ ok: true }) : notFound(c, "Bildirim bulunamadı.");
});

app.post("/notifications/read-all", (c) => {
  const updated = markAllNotificationsRead(db);
  return c.json({ ok: true, updated });
});

app.delete("/notifications", (c) => {
  const deleted = clearNotifications(db);
  return c.json({ ok: true, deleted });
});

// ---- Security, Sandbox & Command Audit Logs (Stage 7: RAG-45) ----

app.get("/security/policy", (c) => {
  return c.json({
    sandboxMode: getSandboxMode(db),
    tools: AVAILABLE_TOOLS,
    agents: listAgents(db).map((a) => ({
      id: a.id,
      name: a.name,
      role: a.role,
      tools: a.tools,
    })),
  });
});

app.put("/security/policy", async (c) => {
  const body = await c.req.json<{ sandboxMode?: unknown }>().catch(() => null);
  const mode = body?.sandboxMode;
  if (mode !== "workspace" && mode !== "strict" && mode !== "off") {
    throw new HttpError(400, "Geçerli sandbox modu seçin: workspace, strict veya off.");
  }
  return c.json({ sandboxMode: setSandboxMode(db, mode as SandboxMode) });
});

app.get("/security/logs", (c) => {
  const limit = Number(c.req.query("limit") ?? 80);
  return c.json({ logs: listCommandLogs(db, Number.isFinite(limit) ? limit : 80) });
});

app.delete("/security/logs", (c) => {
  return c.json({ ok: true, deleted: clearCommandLogs(db) });
});

// ---- Hooks Management ----

app.get("/hooks", (c) => {
  const workspaceDir = c.req.query("workspaceDir")?.trim() || "";
  return c.json(getHooksOverview(workspaceDir || null));
});

app.put("/hooks", async (c) => {
  const body = await c.req
    .json<{
      scope?: unknown;
      workspaceDir?: unknown;
      hooks?: unknown;
    }>()
    .catch(() => null);
  const scope = body?.scope === "user" || body?.scope === "project" ? (body.scope as HookScope) : null;
  if (!scope) {
    throw new HttpError(400, "Geçerli kapsam seçin: project veya user.");
  }
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : "";
  if (scope === "project" && !workspaceDir) {
    throw new HttpError(400, "Proje hook'u kaydetmek için klasöre bağlı bir proje seçin.");
  }
  if (!body?.hooks || typeof body.hooks !== "object" || Array.isArray(body.hooks)) {
    throw new HttpError(400, "hooks alanı nesne olmalıdır.");
  }
  const saved = saveHooksFile({
    scope,
    workspaceDir,
    hooks: body.hooks as Partial<Record<HookEventName, HookDefinition[]>>,
  });
  if (!saved.ok) {
    throw new HttpError(400, saved.error);
  }
  return c.json(getHooksOverview(workspaceDir || null));
});

app.post("/hooks/test", async (c) => {
  const body = await c.req
    .json<{
      scope?: unknown;
      workspaceDir?: unknown;
      event?: unknown;
      hook?: unknown;
      payload?: unknown;
    }>()
    .catch(() => null);
  const scope = body?.scope === "user" || body?.scope === "project" ? (body.scope as HookScope) : "project";
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : "";
  if (scope === "project" && !workspaceDir) {
    throw new HttpError(400, "Proje hook'unu test etmek için klasöre bağlı bir proje seçin.");
  }
  const event = typeof body?.event === "string" ? (body.event as HookEventName) : "preToolUse";
  const hookDef = body?.hook as HookDefinition | undefined;
  const rootDir = scope === "user" ? resolveUserHooksRoot() : workspaceDir;
  const compiled = compileSingleHook(scope, rootDir, event, hookDef as HookDefinition);
  if (!compiled.ok) {
    throw new HttpError(400, compiled.error);
  }
  const extraPayload =
    body?.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
      ? (body.payload as Record<string, unknown>)
      : {};
  const result = await runCommandHook(
    compiled.hook,
    {
      hook_event_name: event,
      workspace_dir: workspaceDir,
      session_id: "test-session",
      chat_id: "test-chat",
      run_id: "test-run",
      agent_id: "test-agent",
      ...extraPayload,
    },
    c.req.raw.signal,
  );
  return c.json({ result });
});

// ---- Markdown Export (Stage 7: RAG-46) ----

app.post("/export/chat/:id", async (c) => {
  const body = await c.req.json<{ workspaceDir?: unknown }>().catch(() => null);
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : resolveSafeFallbackWorkspaceDir();
  const { title, markdown } = buildChatMarkdown(db, c.req.param("id"));
  const written = await writeMarkdownFile(workspaceDir, "sohbet", title, markdown);
  return c.json(written);
});

app.post("/export/workflow/:id", async (c) => {
  const body = await c.req.json<{ workspaceDir?: unknown }>().catch(() => null);
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : resolveSafeFallbackWorkspaceDir();
  const { title, markdown } = buildWorkflowMarkdown(db, c.req.param("id"));
  const written = await writeMarkdownFile(workspaceDir, "akis", title, markdown);
  return c.json(written);
});

app.post("/export/workflow-run/:id", async (c) => {
  const body = await c.req
    .json<{ workspaceDir?: unknown; versioned?: unknown; category?: unknown }>()
    .catch(() => null);
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : resolveSafeFallbackWorkspaceDir();
  const { title, markdown } = buildWorkflowRunMarkdown(db, c.req.param("id"));
  if (body?.versioned === true) {
    const category =
      typeof body.category === "string" && body.category.trim() ? body.category.trim() : "icerik";
    const grounding = await buildGroundingContext(db, { query: title, workspaceDir }).catch(
      () => null,
    );
    const written = await writeVersionedMarkdownFile(
      workspaceDir,
      category,
      title,
      markdown,
      grounding?.sources,
    );
    return c.json(written);
  }
  const written = await writeMarkdownFile(workspaceDir, "akis-calistirma", title, markdown);
  return c.json(written);
});

app.post("/export/content", async (c) => {
  const body = await c.req
    .json<{
      category?: unknown;
      title?: unknown;
      markdown?: unknown;
      workspaceDir?: unknown;
      includeSources?: unknown;
      query?: unknown;
    }>()
    .catch(() => null);
  const title = typeof body?.title === "string" && body.title.trim() ? body.title.trim() : "belge";
  const category =
    typeof body?.category === "string" && body.category.trim() ? body.category.trim() : "icerik";
  const markdown = typeof body?.markdown === "string" ? body.markdown : "";
  if (!markdown.trim()) {
    throw new HttpError(400, "Dışa aktarılacak içerik boş olamaz.");
  }
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : resolveSafeFallbackWorkspaceDir();
  const grounding =
    body?.includeSources === false
      ? null
      : await buildGroundingContext(db, {
          query: typeof body?.query === "string" && body.query.trim() ? body.query.trim() : title,
          workspaceDir,
        }).catch(() => null);
  const written = await writeVersionedMarkdownFile(
    workspaceDir,
    category,
    title,
    markdown,
    grounding?.sources,
  );
  return c.json(written);
});

app.post("/export/studio-task", async (c) => {
  const body = await c.req
    .json<{
      title?: unknown;
      workspaceDir?: unknown;
      targetPath?: unknown;
      skipWrite?: unknown;
      messages?: Array<{ sender: string; time?: string; text: string }>;
      nodes?: Array<{ name: string; role?: string; status?: string; output?: string }>;
    }>()
    .catch(() => null);
  const title = typeof body?.title === "string" && body.title.trim() ? body.title.trim() : "gorev";
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : resolveSafeFallbackWorkspaceDir();
  const targetPath =
    typeof body?.targetPath === "string" && body.targetPath.trim() ? body.targetPath.trim() : "";
  const skipWrite = body?.skipWrite === true;
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const nodes = Array.isArray(body?.nodes) ? body.nodes : [];
  const markdown = buildStudioTaskMarkdown({ title, messages, nodes });
  if (targetPath) {
    const written = await writeMarkdownToPath(targetPath, markdown);
    return c.json(written);
  }
  if (skipWrite) {
    return c.json({
      path: "",
      filename: suggestMarkdownFilename("gorev", title),
      bytes: Buffer.byteLength(markdown, "utf8"),
      markdown,
    });
  }
  const written = await writeMarkdownFile(workspaceDir, "gorev", title, markdown);
  return c.json(written);
});

// ---- App Version & Update Status (Stage 7: RAG-47) ----

app.get("/app/version", async (c) => {
  const ragHealth = await getRagSidecarHealth();
  return c.json({
    version: "1.0.0",
    nodeVersion: process.version,
    platform: process.platform,
    updateChannel: "stable",
    pythonRagAvailable: ragHealth.reachable,
  });
});

app.delete("/projects/:id/decisions/:decisionId", (c) => {
  return deleteProjectDecision(db, c.req.param("decisionId"))
    ? c.json({ ok: true })
    : notFound(c, "Karar kaydı bulunamadı.");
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
      : resolveSafeFallbackWorkspaceDir();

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
      : resolveSafeFallbackWorkspaceDir();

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
      : resolveSafeFallbackWorkspaceDir();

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

  const wfPromptHook = await dispatchHook(
    "beforeSubmitPrompt",
    { workspaceDir, signal: c.req.raw.signal },
    { prompt: input, source: "workflow", workflow_id: workflow.id, workflow_name: workflow.name },
    "UserPromptSubmit",
  );
  if (wfPromptHook.permission === "deny") {
    throw new HttpError(
      403,
      wfPromptHook.userMessage ?? wfPromptHook.agentMessage ?? "Hook iş akışı girdisini engelledi.",
    );
  }
  const effectiveWorkflowInput = [
    ...(wfPromptHook.additionalContexts.length > 0
      ? [`[Hook bağlamı]\n${wfPromptHook.additionalContexts.join("\n\n")}`]
      : []),
    wfPromptHook.updatedPrompt ?? input,
  ].join("\n\n");

  return streamSSE(c, async (stream) => {
    const send = (payload: Record<string, unknown>) =>
      stream.writeSSE({ data: JSON.stringify(payload) });

    await runWorkflowWithLangGraph(
      db,
      workflow,
      {
        input: effectiveWorkflowInput,
        workspaceDir,
        signal: c.req.raw.signal,
        fallbackModel,
      },
      async (event) => {
        if (event.type === "run_done") {
          void dispatchHook(
            "stop",
            { workspaceDir, runId: event.runId },
            { source: "workflow", workflow_id: workflow.id, status: event.status },
          );
          createNotification(db, {
            kind: "task_done",
            title: `İş akışı tamamlandı: ${workflow.name}`,
            body: effectiveWorkflowInput.slice(0, 140),
            sourceType: "workflow",
            sourceId: event.runId,
          });
        }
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

app.get("/workflow-runs/:id/checkpoints", async (c) => {
  const runId = c.req.param("id");
  const detail = getWorkflowRun(db, runId);
  if (!detail) {
    return notFound(c, "Akış kaydı bulunamadı.");
  }
  const checkpoints = await listWorkflowRunCheckpoints(db, runId);
  return c.json({ runId, checkpoints });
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

app.get("/settings/orchestrator", (c) => {
  return c.json(getOrchestratorSettings(db));
});

app.put("/settings/orchestrator", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body) {
    throw new HttpError(400, "Geçersiz istek gövdesi.");
  }
  return c.json(setOrchestratorSettings(db, body));
});

app.get("/orchestrator/inventory", async (c) => {
  return c.json(await buildInventory(db));
});

function readRagFields(body: Record<string, unknown> | { ragEnabled?: unknown; ragIndexId?: unknown } | null) {
  return {
    ragEnabled: body?.ragEnabled === false ? false : true,
    ragIndexId:
      typeof body?.ragIndexId === "string" && body.ragIndexId.trim() ? body.ragIndexId.trim() : null,
  };
}

function readManagerFields(body: {
  managerMode?: unknown;
  managerProviderId?: unknown;
  managerModel?: unknown;
} | null) {
  return {
    managerMode: typeof body?.managerMode === "string" ? body.managerMode : "auto",
    managerProviderId:
      typeof body?.managerProviderId === "string" && body.managerProviderId.trim()
        ? body.managerProviderId.trim()
        : null,
    managerModel:
      typeof body?.managerModel === "string" && body.managerModel.trim()
        ? body.managerModel.trim()
        : null,
  };
}

app.post("/orchestrator/plan", async (c) => {
  const body = await c.req
    .json<{
      task?: unknown;
      workspaceDir?: unknown;
      presetId?: unknown;
      managerMode?: unknown;
      managerProviderId?: unknown;
      managerModel?: unknown;
    }>()
    .catch(() => null);
  const task = typeof body?.task === "string" ? body.task.trim() : "";
  if (!task) {
    throw new HttpError(400, "Görev metni boş olamaz.");
  }
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : resolveSafeFallbackWorkspaceDir();
  const presetId =
    typeof body?.presetId === "string" && body.presetId.trim() ? body.presetId.trim() : null;
  const projectId =
    typeof (body as { projectId?: unknown } | null)?.projectId === "string" &&
    ((body as { projectId?: string }).projectId ?? "").trim()
      ? (body as { projectId: string }).projectId.trim()
      : null;

  try {
    const result = await planOrchestration(db, {
      task,
      workspaceDir,
      presetId,
      projectId,
      ...readManagerFields(body),
      ...readRagFields(body),
    });
    return c.json(result);
  } catch (error) {
    throw new HttpError(
      400,
      error instanceof Error ? error.message : "Yönetici planı oluşturulamadı.",
    );
  }
});

function parseExistingAgents(raw: unknown): ExistingGridAgent[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item) => {
      const targetType: CapabilityTargetType | null =
        item.targetType === "cli" || item.targetType === "agent" || item.targetType === "model"
          ? item.targetType
          : null;
      const history = Array.isArray(item.conversationHistory)
        ? item.conversationHistory
            .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === "object"))
            .map((h) => ({
              role: (h.role === "assistant" ? "assistant" : "user") as "user" | "assistant",
              content: typeof h.content === "string" ? h.content : "",
            }))
            .filter((h) => h.content.trim().length > 0)
        : undefined;
      return {
        id: typeof item.id === "string" ? item.id.trim() : "",
        name: typeof item.name === "string" ? item.name.trim() : "Ajan",
        role: typeof item.role === "string" ? item.role.trim() : "Uzman Ajan",
        targetType,
        targetId: typeof item.targetId === "string" && item.targetId.trim() ? item.targetId.trim() : null,
        providerId:
          typeof item.providerId === "string" && item.providerId.trim() ? item.providerId.trim() : null,
        model: typeof item.model === "string" && item.model.trim() ? item.model.trim() : null,
        targetLabel:
          typeof item.targetLabel === "string" && item.targetLabel.trim() ? item.targetLabel.trim() : null,
        status: typeof item.status === "string" ? item.status : "idle",
        externalSessionId:
          typeof item.externalSessionId === "string" && item.externalSessionId.trim()
            ? item.externalSessionId.trim()
            : null,
        lastOutput: typeof item.lastOutput === "string" ? item.lastOutput : "",
        conversationHistory: history,
      };
    })
    .filter((item) => Boolean(item.id));
}

app.get("/studio/sessions", (c) => {
  syncSessionWorkspaceProjects(db);
  return c.json({ sessions: listStudioSessions(db) });
});

app.get("/studio/sessions/:id", (c) => {
  const session = getStudioSession(db, c.req.param("id"));
  if (!session) {
    return notFound(c, "Stüdyo oturumu bulunamadı.");
  }
  return c.json({ session });
});

app.put("/studio/sessions/:id", async (c) => {
  const id = c.req.param("id").trim();
  if (!id) {
    throw new HttpError(400, "Geçersiz oturum kimliği.");
  }
  const body = await c.req.json<Partial<StudioSessionSnapshot>>().catch(() => null);
  if (!body || typeof body !== "object") {
    throw new HttpError(400, "Geçersiz oturum verisi.");
  }
  upsertStudioSessionSnapshot(db, {
    id,
    title: typeof body.title === "string" ? body.title : "Görev Oturumu",
    subtitle: typeof body.subtitle === "string" ? body.subtitle : "",
    status: typeof body.status === "string" ? body.status : "idle",
    updatedAt: typeof body.updatedAt === "string" ? body.updatedAt : "",
    projectId: body.projectId ?? null,
    workspaceDir: typeof body.workspaceDir === "string" ? body.workspaceDir : null,
    presetId: typeof body.presetId === "string" ? body.presetId : "builtin-preset-auto",
    orchestratorModelKey:
      typeof body.orchestratorModelKey === "string" ? body.orchestratorModelKey : "auto",
    plan: body.plan ?? null,
    selectedNodeId: body.selectedNodeId ?? null,
    openTabs: Array.isArray(body.openTabs) ? body.openTabs : [],
    chatMessages: Array.isArray(body.chatMessages) ? body.chatMessages : [],
    nodes: Array.isArray(body.nodes) ? body.nodes : [],
    edges: Array.isArray(body.edges) ? body.edges : [],
  });
  return c.json({ ok: true });
});

app.delete("/studio/sessions/:id", (c) => {
  const ok = deleteStudioSession(db, c.req.param("id"));
  return c.json({ ok });
});

function streamDetachedRunOverSSE(c: Context, rec: DetachedRunRecord, afterSeq = 0) {
  return streamSSE(c, async (stream) => {
    const stopKeepalive = startSseKeepalive(stream, c.req.raw.signal);
    let writeChain = Promise.resolve();
    let closed = c.req.raw.signal.aborted;

    const { unsubscribe, done } = subscribeToDetachedRun(rec, afterSeq, (entry) => {
      if (closed) return;
      const payload = JSON.stringify({
        ...(entry.event as unknown as Record<string, unknown>),
        _seq: entry.seq,
      });
      writeChain = writeChain
        .then(() => {
          if (closed) return;
          return stream.writeSSE({ data: payload });
        })
        .catch(() => {
          closed = true;
          unsubscribe();
        });
    });

    const onDisconnect = () => {
      closed = true;
      // İstemci bağlantısı kopsa (sayfa yenilense) bile arka plan çalışması İPTAL EDİLMEZ;
      // yalnızca bu SSE dinleyicisi ayrılır.
      unsubscribe();
    };
    if (c.req.raw.signal.aborted) {
      onDisconnect();
    } else {
      c.req.raw.signal.addEventListener("abort", onDisconnect, { once: true });
    }

    try {
      await done;
      await writeChain;
    } finally {
      c.req.raw.signal.removeEventListener("abort", onDisconnect);
      unsubscribe();
      stopKeepalive();
    }
  });
}

app.get("/studio/sessions/:id/active-run", (c) => {
  const sessionId = c.req.param("id");
  const rec = getLatestSessionRunRecord(sessionId);
  return c.json({ run: rec ? toRunSummary(rec) : null });
});

app.get("/studio/sessions/:id/stream", (c) => {
  const sessionId = c.req.param("id");
  const requestedRunId = c.req.query("runId")?.trim() || null;
  const rawAfter = Number(c.req.query("afterSeq") ?? "0");
  const afterSeq = Number.isFinite(rawAfter) && rawAfter >= 0 ? Math.floor(rawAfter) : 0;

  const rec = requestedRunId
    ? getDetachedRunRecord(requestedRunId)
    : getLatestSessionRunRecord(sessionId);
  if (!rec) {
    return notFound(c, "Bu oturum için aktif veya yakın zamanda tamamlanmış bir akış bulunamadı.");
  }
  return streamDetachedRunOverSSE(c, rec, afterSeq);
});

app.post("/orchestrator/execute", async (c) => {
  const body = await c.req
    .json<{
      studioSessionId?: unknown;
      task?: unknown;
      workspaceDir?: unknown;
      presetId?: unknown;
      projectId?: unknown;
      managerMode?: unknown;
      managerProviderId?: unknown;
      managerModel?: unknown;
      existingAgents?: unknown;
      plan?: OrchestratorPlan;
    }>()
    .catch(() => null);

  const studioSessionId =
    typeof body?.studioSessionId === "string" && body.studioSessionId.trim()
      ? body.studioSessionId.trim()
      : null;
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : resolveSafeFallbackWorkspaceDir();
  const projectId =
    typeof body?.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null;
  const existingAgents = parseExistingAgents(body?.existingAgents);

  const plan = body?.plan ?? null;
  const task = typeof body?.task === "string" ? body.task.trim() : "";
  if (!plan && !task) {
    throw new HttpError(400, "Görev metni veya yürütülecek plan gereklidir.");
  }
  const presetId =
    typeof body?.presetId === "string" && body.presetId.trim() ? body.presetId.trim() : null;
  const managerFields = readManagerFields(body);
  const ragFields = readRagFields(body);

  // Planlamayı SSE akışı açıldıktan sonra arka planda çalıştır; istemci 0. ms'de canlı durum alır
  const rec = startDetachedOrchestration(db, {
    studioSessionId,
    task: plan?.task ?? task,
    plan,
    planFactory: plan
      ? undefined
      : async () => {
          const planned = await planOrchestration(db, {
            task,
            workspaceDir,
            presetId,
            projectId,
            existingAgents,
            ...managerFields,
            ...ragFields,
          });
          return { plan: planned.plan };
        },
    planningPhase: "planning",
    planningMessage:
      existingAgents.length > 0
        ? `Yönetici Ajan isteği analiz ediyor (${existingAgents.length} mevcut ajan değerlendiriliyor)...`
        : "Yönetici Ajan görevi analiz ediyor ve çalışma planını oluşturuyor...",
    workspaceDir,
    projectId,
    existingAgents,
    ...ragFields,
    notifyOnDone: true,
  });

  return streamDetachedRunOverSSE(c, rec, 0);
});

app.post("/orchestrator/run-node", async (c) => {
  const body = await c.req
    .json<{
      nodeId?: unknown;
      nodeName?: unknown;
      role?: unknown;
      systemPrompt?: unknown;
      agentId?: unknown;
      providerId?: unknown;
      model?: unknown;
      externalSessionId?: unknown;
      conversationHistory?: unknown;
      prompt?: unknown;
      upstreamOutputs?: unknown;
      workspaceDir?: unknown;
      projectId?: unknown;
    }>()
    .catch(() => null);

  const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) {
    throw new HttpError(400, "Tekil ajan çalıştırma talimatı boş olamaz.");
  }

  const nodeId = typeof body?.nodeId === "string" && body.nodeId.trim() ? body.nodeId.trim() : null;
  const nodeName =
    typeof body?.nodeName === "string" && body.nodeName.trim() ? body.nodeName.trim() : "Ajan";
  const role =
    typeof body?.role === "string" && body.role.trim() ? body.role.trim() : "Uzman Ajan";
  const systemPrompt = typeof body?.systemPrompt === "string" ? body.systemPrompt : "";
  const agentId =
    typeof body?.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : null;
  const providerId =
    typeof body?.providerId === "string" && body.providerId.trim() ? body.providerId.trim() : null;
  const model = typeof body?.model === "string" && body.model.trim() ? body.model.trim() : null;
  const externalSessionId =
    typeof body?.externalSessionId === "string" && body.externalSessionId.trim()
      ? body.externalSessionId.trim()
      : null;
  const conversationHistory = Array.isArray(body?.conversationHistory)
    ? body.conversationHistory
        .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === "object"))
        .map((h) => ({
          role: (h.role === "assistant" ? "assistant" : "user") as "user" | "assistant",
          content: typeof h.content === "string" ? h.content : "",
        }))
        .filter((h) => h.content.trim().length > 0)
    : undefined;
  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : resolveSafeFallbackWorkspaceDir();
  const projectId =
    typeof body?.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null;

  const upstreamOutputs = Array.isArray(body?.upstreamOutputs)
    ? body.upstreamOutputs
        .filter((u): u is Record<string, unknown> => Boolean(u && typeof u === "object"))
        .map((u) => ({
          name: typeof u.name === "string" ? u.name : "Bağlı Ajan",
          role: typeof u.role === "string" ? u.role : undefined,
          output: typeof u.output === "string" ? u.output : "",
        }))
    : [];

  return streamSSE(c, async (stream) => {
    const send = (payload: Record<string, unknown>) =>
      stream.writeSSE({ data: JSON.stringify(payload) });
    const stopKeepalive = startSseKeepalive(stream, c.req.raw.signal);

    try {
      await executeSingleNode(
        db,
        {
          nodeId,
          nodeName,
          role,
          systemPrompt,
          agentId,
          providerId,
          model,
          externalSessionId,
          conversationHistory,
          prompt,
          upstreamOutputs,
          workspaceDir,
          projectId,
          signal: c.req.raw.signal,
          ...readRagFields(body),
        },
        async (ev) => {
          await send(ev as unknown as Record<string, unknown>);
        },
      );
    } finally {
      stopKeepalive();
    }
  });
});

app.post("/orchestrator/runs/:runId/cancel", (c) => {
  const cancelled = cancelDetachedRun(c.req.param("runId"));
  return c.json({ ok: cancelled });
});

app.post("/orchestrator/runs/:runId/steps/:stepIndex/cancel", (c) => {
  const stepIndex = Number(c.req.param("stepIndex"));
  if (!Number.isInteger(stepIndex) || stepIndex < 0) {
    throw new HttpError(400, "Geçersiz adım indeksi.");
  }
  const cancelled = cancelOrchestrationStep(c.req.param("runId"), stepIndex);
  return c.json({ ok: cancelled });
});

app.get("/orchestrator/runs/:runId/status", (c) => {
  const telemetry = getActiveRunTelemetry(c.req.param("runId"));
  if (!telemetry) {
    return notFound(c, "Aktif çalışma bulunamadı.");
  }
  return c.json({ steps: telemetry });
});

app.get("/orchestrator/runs/interrupted", (c) => {
  const runs = listInterruptedOrchestrationRuns(db).map((run) => ({
    runId: run.runId,
    studioSessionId: run.studioSessionId,
    task: run.plan.task,
    status: run.status,
    pendingApprovalId: run.pendingApprovalId,
    pendingApproval: run.pendingApproval,
    updatedAt: run.updatedAt,
  }));
  return c.json({ runs });
});

app.post("/orchestrator/runs/:runId/resume", async (c) => {
  const runId = c.req.param("runId");
  const body = await c.req.json<{ approved?: unknown }>().catch(() => null);
  if (!body || typeof body.approved !== "boolean") {
    throw new HttpError(400, "approved (boolean) alanı gereklidir.");
  }
  const rec = startDetachedOrchestrationResume(db, runId, {
    approved: body.approved,
    notifyOnDone: true,
  });
  if (!rec) {
    return notFound(c, "Duraklatılmış orkestrasyon çalıştırması bulunamadı.");
  }
  return streamDetachedRunOverSSE(c, rec, 0);
});

app.get("/orchestrator/runs/:runId/checkpoints", async (c) => {
  const runId = c.req.param("runId");
  const checkpoints = await listOrchestrationRunCheckpoints(db, runId);
  return c.json({ runId, checkpoints });
});

app.post("/orchestrator/runs/:runId/message", async (c) => {
  const body = await c.req.json<{ message?: unknown }>().catch(() => null);
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message) {
    throw new HttpError(400, "Canlı mesaj boş olamaz.");
  }
  const result = await sendMessageToActiveRun(c.req.param("runId"), message);
  if (!result) {
    return notFound(c, "Aktif çalışma bulunamadı veya tamamlandı.");
  }
  return c.json(result);
});

app.post("/orchestrator/intervene", async (c) => {
  const body = await c.req
    .json<{
      studioSessionId?: unknown;
      originalTask?: unknown;
      intervention?: unknown;
      priorSteps?: unknown;
      existingAgents?: unknown;
      workspaceDir?: unknown;
      presetId?: unknown;
      projectId?: unknown;
      managerMode?: unknown;
      managerProviderId?: unknown;
      managerModel?: unknown;
    }>()
    .catch(() => null);

  const studioSessionId =
    typeof body?.studioSessionId === "string" && body.studioSessionId.trim()
      ? body.studioSessionId.trim()
      : null;
  const originalTask = typeof body?.originalTask === "string" ? body.originalTask.trim() : "";
  const intervention = typeof body?.intervention === "string" ? body.intervention.trim() : "";
  if (!intervention) {
    throw new HttpError(400, "Kullanıcı müdahale mesajı boş olamaz.");
  }

  const workspaceDir =
    typeof body?.workspaceDir === "string" && body.workspaceDir.trim()
      ? body.workspaceDir.trim()
      : resolveSafeFallbackWorkspaceDir();
  const presetId =
    typeof body?.presetId === "string" && body.presetId.trim() ? body.presetId.trim() : null;
  const projectId =
    typeof body?.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null;
  const existingAgents = parseExistingAgents(body?.existingAgents);

  const priorSteps: PriorStepContext[] = Array.isArray(body?.priorSteps)
    ? body.priorSteps
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
        .map((s) => ({
          name: typeof s.name === "string" ? s.name : "Adım",
          status:
            s.status === "done" || s.status === "stopped" || s.status === "error"
              ? s.status
              : "stopped",
          output: typeof s.output === "string" ? s.output : "",
        }))
    : [];

  const managerFields = readManagerFields(body);
  const ragFields = readRagFields(body);

  const rec = startDetachedOrchestration(db, {
    studioSessionId,
    task: originalTask || intervention,
    planFactory: async () => {
      const planned = await planIntervention(db, {
        originalTask: originalTask || intervention,
        intervention,
        priorSteps,
        existingAgents,
        workspaceDir,
        presetId,
        projectId,
        ...managerFields,
        ...ragFields,
      });
      return { plan: planned.plan, interventionNote: planned.evaluationNote };
    },
    planningPhase: "intervening",
    planningMessage: "Yönetici Ajan müdahalenizi değerlendiriyor ve planı güncelliyor...",
    workspaceDir,
    projectId,
    priorSteps,
    existingAgents,
    ...ragFields,
    notifyOnDone: true,
  });

  return streamDetachedRunOverSSE(c, rec, 0);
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
  ragEnabled?: unknown;
  ragIndexId?: unknown;
  attachmentIds?: unknown;
};

const MAX_TOOL_ROUNDS = 8;
// Geçmişteki görseller her turda yeniden gönderilmez; yalnızca son N görselli mesajın görselleri tutulur.
const MAX_HISTORY_IMAGE_MESSAGES = 3;

app.post("/attachments", async (c) => {
  const body = await c.req
    .json<{ chatId?: unknown; fileName?: unknown; dataBase64?: unknown }>()
    .catch(() => null);
  const chatId = typeof body?.chatId === "string" ? body.chatId.trim() : "";
  const dataBase64 = typeof body?.dataBase64 === "string" ? body.dataBase64 : "";
  if (!chatId) {
    throw new HttpError(400, "Sohbet kimliği (chatId) gereklidir.");
  }
  if (!dataBase64) {
    throw new HttpError(400, "Görsel verisi gereklidir.");
  }
  const attachment = saveImageAttachment(db, {
    chatId,
    fileName: typeof body?.fileName === "string" ? body.fileName : "gorsel",
    dataBase64,
  });
  return c.json({ attachment });
});

app.get("/attachments/:id", (c) => {
  const found = loadAttachmentData(db, c.req.param("id"));
  if (!found) {
    return notFound(c, "Görsel bulunamadı.");
  }
  return new Response(new Uint8Array(found.data), {
    headers: {
      "Content-Type": found.mime,
      "Cache-Control": "private, max-age=3600",
    },
  });
});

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
      : resolveSafeFallbackWorkspaceDir();
  const requestedAttachmentIds = Array.isArray(body?.attachmentIds)
    ? body.attachmentIds.filter((id): id is string => typeof id === "string" && id.trim() !== "").map((id) => id.trim())
    : [];

  if (!content && requestedAttachmentIds.length === 0) {
    throw new HttpError(400, "Mesaj boş olamaz.");
  }
  // Mesaj kaydedilmeden önce görsel bağlantıları doğrulanır (yarım kayıt oluşmasın).
  const attachmentIds = assertLinkableAttachments(db, chatId, requestedAttachmentIds);
  const attachmentNames = attachmentIds
    .map((id) => loadAttachmentData(db, id)?.fileName)
    .filter((name): name is string => Boolean(name));
  const titleSource = content || "Görsel sorusu";

  const requestedAgentId =
    typeof body?.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : null;
  const promptHook = await dispatchHook(
    "beforeSubmitPrompt",
    { workspaceDir, chatId, agentId: requestedAgentId, signal: c.req.raw.signal },
    { prompt: content, source: "chat" },
    "UserPromptSubmit",
  );
  if (promptHook.permission === "deny") {
    throw new HttpError(
      403,
      promptHook.userMessage ?? promptHook.agentMessage ?? "Hook mesaj gönderimini engelledi.",
    );
  }
  const effectiveContent = promptHook.updatedPrompt ?? content;
  const promptHookContextBlock =
    promptHook.additionalContexts.length > 0
      ? `[Hook bağlamı]\n${promptHook.additionalContexts.join("\n\n")}`
      : "";

  const cliToolId =
    typeof body?.cliToolId === "string" && body.cliToolId.trim() ? body.cliToolId.trim() : null;

  if (cliToolId) {
    const adapter = getAdapter(cliToolId);
    if (!adapter) {
      throw new HttpError(400, "Seçilen oturumlu araç bulunamadı.");
    }
    const cliModel =
      typeof body?.cliModel === "string" && body.cliModel.trim() ? body.cliModel.trim() : null;
    const cliAgentId =
      typeof body?.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : null;
    const cliAgent = cliAgentId ? getAgent(db, cliAgentId) : null;
    const isPersonalAssistant = cliAgent?.id === "builtin-asistan";

    const label = cliModel ? `${adapter.name} · ${cliModel}` : `${adapter.name} (oturumlu)`;
    const userMessage = appendMessage(db, chatId, "user", effectiveContent, null);
    linkAttachmentsToMessage(db, userMessage.id, attachmentIds);
    touchChat(db, chatId, null, label, titleSource, cliAgent?.id ?? null);

    const ragFields = readRagFields(body);
    const grounding = await buildGroundingContext(db, {
      query: effectiveContent,
      workspaceDir,
      ragEnabled: ragFields.ragEnabled,
      ragIndexId: ragFields.ragIndexId,
    });

    const promptParts: string[] = [];
    if (cliAgent?.systemPrompt) {
      promptParts.push(cliAgent.systemPrompt);
    }
    if (promptHookContextBlock) {
      promptParts.push(promptHookContextBlock);
    }
    if (isPersonalAssistant) {
      promptParts.push(buildAssistantContextBlock(db));
    }
    if (grounding.text) {
      promptParts.push(grounding.text);
    }
    if (attachmentNames.length > 0) {
      promptParts.push(
        `[Kullanıcı görsel ekledi: ${attachmentNames.join(", ")}. Oturumlu CLI araçları görseli doğrudan okuyamaz; görsel içeriği gerekiyorsa bir model sağlayıcısı seçin.]`,
      );
    }
    const priorMessages = listMessages(db, chatId).slice(-12, -1);
    if (priorMessages.length > 0) {
      promptParts.push(
        "### Önceki Sohbet Mesajları\n" +
          priorMessages
            .map((m) => `${m.role === "user" ? "Kullanıcı" : "Asistan"}: ${m.content}`)
            .join("\n"),
      );
    }
    promptParts.push(`Kullanıcı: ${content}`);
    const cliPrompt = promptParts.join("\n\n---\n\n");

    return streamSSE(c, async (stream) => {
      const send = (payload: Record<string, unknown>) =>
        stream.writeSSE({ data: JSON.stringify(payload) });
      const stopKeepalive = startSseKeepalive(stream, c.req.raw.signal);

      let answer = "";
      try {
        for await (const event of adapter.run({
          prompt: cliPrompt,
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

        let finalAnswer = answer.trim();
        if (isPersonalAssistant && finalAnswer) {
          const parsed = parseAssistantActions(finalAnswer);
          finalAnswer = parsed.cleanedText || finalAnswer;
          for (let i = 0; i < parsed.actions.length; i++) {
            const act = parsed.actions[i];
            const callId = `cli_act_${Date.now()}_${i}`;
            const hookCtx = {
              workspaceDir,
              chatId,
              agentId: cliAgent?.id ?? null,
              signal: c.req.raw.signal,
            };
            const preHook = await runPreToolHooks(act.tool, act.args, hookCtx);
            const effectiveArgs = preHook.args;
            await send({ type: "tool_call", id: callId, name: act.tool, args: effectiveArgs });
            let res: { ok: boolean; output: string };
            if (preHook.permission === "deny" || preHook.permission === "ask") {
              res = {
                ok: false,
                output:
                  preHook.agentMessage ??
                  preHook.userMessage ??
                  `Hook "${act.tool}" aracını engelledi.`,
              };
            } else {
              res = await executeTool(act.tool, effectiveArgs, workspaceDir, db);
              await runPostToolHooks(act.tool, effectiveArgs, res, hookCtx);
            }
            await send({
              type: "tool_result",
              id: callId,
              name: act.tool,
              ok: res.ok,
              output: res.output,
            });
          }
        }

        const saved = appendMessage(db, chatId, "assistant", finalAnswer || "(Çıktı yok)", label);
        touchChat(db, chatId, null, label, undefined, cliAgent?.id ?? null);
        if (finalAnswer) {
          recordMemoryItem(db, {
            kind: "chat",
            sourceId: chatId,
            title: effectiveContent.slice(0, 120),
            content: finalAnswer.slice(0, 2000),
          });
        }
        await dispatchHook(
          "stop",
          { workspaceDir, chatId, agentId: cliAgent?.id ?? null },
          { source: "chat_cli", status: "completed" },
        );
        await send({ type: "done", message: saved, sources: grounding.sources });
      } catch (error) {
        if (c.req.raw.signal.aborted) {
          return;
        }
        const message = error instanceof Error ? error.message : "Bilinmeyen hata.";
        await send({ type: "error", message });
      } finally {
        stopKeepalive();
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

  const userMessage = appendMessage(db, chatId, "user", effectiveContent, null);
  linkAttachmentsToMessage(db, userMessage.id, attachmentIds);
  touchChat(db, chatId, providerId, model, titleSource, agent?.id ?? null);

  const ragFields = readRagFields(body);
  const grounding = await buildGroundingContext(db, {
    query: effectiveContent,
    workspaceDir,
    ragEnabled: ragFields.ragEnabled,
    ragIndexId: ragFields.ragIndexId,
  });

  const history: ChatTurn[] = [];
  if (agent?.systemPrompt) {
    history.push({ role: "system", content: agent.systemPrompt });
  }
  if (promptHookContextBlock) {
    history.push({ role: "system", content: promptHookContextBlock });
  }
  if (grounding.text) {
    history.push({ role: "system", content: grounding.text });
  }
  const allMessages = listMessages(db, chatId);
  const imageMessageIds = new Set(
    allMessages
      .filter((message) => message.attachments.length > 0)
      .slice(-MAX_HISTORY_IMAGE_MESSAGES)
      .map((message) => message.id),
  );
  for (const message of allMessages) {
    if (message.attachments.length === 0) {
      history.push({ role: message.role, content: message.content });
      continue;
    }
    const names = message.attachments.map((a) => a.fileName).join(", ");
    if (message.role === "user" && imageMessageIds.has(message.id)) {
      history.push({
        role: "user",
        content: message.content || "(görsel)",
        images: loadChatImages(db, message.attachments.map((a) => a.id)),
      });
    } else {
      // Eski görseller yeniden gönderilmez; yalnızca adları metinde kalır.
      const note = `[Önceki görsel: ${names}]`;
      history.push({
        role: message.role,
        content: message.content ? `${message.content}\n${note}` : note,
      });
    }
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
        const llmStartedAt = Date.now();
        let usage: { tokensIn: number | null; tokensOut: number | null } = {
          tokensIn: null,
          tokensOut: null,
        };

        const generator = streamCompletion(
          provider,
          model,
          history,
          c.req.raw.signal,
          toolDefs.length > 0 ? toolDefs : undefined,
          (u) => {
            usage = u;
          },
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

        try {
          recordSpan(db, {
            runId: chatId,
            kind: "llm",
            name: `chat_round_${round + 1}`,
            status: "ok",
            provider: provider.name,
            model,
            tokensIn: usage.tokensIn,
            tokensOut: usage.tokensOut,
            latencyMs: Date.now() - llmStartedAt,
          });
        } catch {
          // yoksay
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

        const pendingToolImages: ChatImage[] = [];
        for (const tc of toolCalls) {
          const hookCtx = {
            workspaceDir,
            chatId,
            agentId: agent?.id ?? null,
            signal: c.req.raw.signal,
          };

          let result: ToolExecutionResult;
          let effectiveArgs = tc.args;
          const extraHookContexts: string[] = [];

          if (!allowedTools.has(tc.name as ToolName)) {
            await send({ type: "tool_call", id: tc.id, name: tc.name, args: tc.args });
            result = { ok: false, output: `Bu ajanın "${tc.name}" aracını kullanma izni yok.` };
          } else if (tc.name === "ask_user") {
            // Kullanıcıya soru: yalnızca bu dal bekler; diğer oturumlar etkilenmez.
            await send({ type: "tool_call", id: tc.id, name: tc.name, args: tc.args });
            const outcome = await askUser({
              db,
              chatId,
              agentId: agent?.id ?? null,
              agentName: agent?.name ?? "Asistan",
              args: tc.args,
              signal: c.req.raw.signal,
              onQuestion: (view) => {
                void send({
                  type: "question_required",
                  questionId: view.id,
                  agentName: view.agentName,
                  question: view.question,
                  options: view.options,
                  allowFreeText: view.allowFreeText,
                  expiresAt: view.expiresAt,
                });
              },
            });
            if (c.req.raw.signal.aborted) {
              return;
            }
            result = { ok: outcome.ok, output: outcome.output };
          } else {
            const toolName = tc.name as ToolName;
            const preHook = await runPreToolHooks(toolName, tc.args, hookCtx);
            effectiveArgs = preHook.args;
            extraHookContexts.push(...preHook.additionalContexts);
            await send({ type: "tool_call", id: tc.id, name: tc.name, args: effectiveArgs });

            if (preHook.permission === "deny") {
              result = {
                ok: false,
                output:
                  preHook.agentMessage ??
                  preHook.userMessage ??
                  `Hook "${toolName}" aracını engelledi.`,
              };
            } else if (isRiskyTool(toolName) || preHook.permission === "ask") {
              const approval = requestApproval({
                chatId,
                toolName,
                args: effectiveArgs,
                signal: c.req.raw.signal,
              });
              const approvalSummary =
                preHook.userMessage ?? describeApproval(toolName, effectiveArgs);
              createNotification(db, {
                kind: "approval_required",
                title: "Onay bekleniyor",
                body: approvalSummary,
                sourceType: "approval",
                sourceId: approval.id,
              });
              await send({
                type: "approval_required",
                approvalId: approval.id,
                toolName,
                args: effectiveArgs,
                summary: approvalSummary,
              });
              const approved = await approval.promise;
              if (c.req.raw.signal.aborted) {
                return;
              }
              if (!approved) {
                recordCommandLog(db, {
                  toolName,
                  command:
                    typeof effectiveArgs.command === "string"
                      ? effectiveArgs.command
                      : typeof effectiveArgs.path === "string"
                        ? effectiveArgs.path
                        : JSON.stringify(effectiveArgs),
                  workspaceDir,
                  sandboxMode: getSandboxMode(db),
                  status: "denied",
                  approved: false,
                  durationMs: 0,
                  outputPreview: "Kullanıcı bu işlemi reddetti.",
                });
                result = { ok: false, output: "Kullanıcı bu işlemi reddetti." };
              } else {
                result = await executeTool(toolName, effectiveArgs, workspaceDir, db);
                const postHook = await runPostToolHooks(toolName, effectiveArgs, result, hookCtx);
                extraHookContexts.push(...postHook.additionalContexts);
              }
            } else {
              result = await executeTool(toolName, effectiveArgs, workspaceDir, db);
              const postHook = await runPostToolHooks(toolName, effectiveArgs, result, hookCtx);
              extraHookContexts.push(...postHook.additionalContexts);
            }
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
          if (result.images && result.images.length > 0) {
            pendingToolImages.push(...result.images);
          }
          if (extraHookContexts.length > 0) {
            history.push({
              role: "system",
              content: `[Hook bağlamı]\n${extraHookContexts.join("\n\n")}`,
            });
          }
        }
        // Görseller tüm araç yanıtlarından sonra kullanıcı turu olarak eklenir (sağlayıcı sırası korunur).
        if (pendingToolImages.length > 0) {
          history.push({
            role: "user",
            content: "[Araç tarafından okunan görsel(ler)]",
            images: pendingToolImages,
          });
        }
      }

      const authorLabel = agent ? `${agent.name} · ${model}` : model;
      const saved = appendMessage(db, chatId, "assistant", fullAnswer, authorLabel);
      touchChat(db, chatId, providerId, model, undefined, agent?.id ?? null);
      if (fullAnswer.trim()) {
        recordMemoryItem(db, {
          kind: "chat",
          sourceId: chatId,
          title: effectiveContent.slice(0, 120),
          content: fullAnswer.trim().slice(0, 2000),
        });
      }
      await dispatchHook(
        "stop",
        { workspaceDir, chatId, agentId: agent?.id ?? null },
        { source: "chat", status: "completed" },
      );
      await send({ type: "done", message: saved, sources: grounding.sources });
    } catch (error) {
      if (c.req.raw.signal.aborted) {
        return;
      }
      const message = error instanceof Error ? error.message : "Bilinmeyen hata.";
      await send({ type: "error", message });
    }
  });
});

let recurringTimer: ReturnType<typeof setInterval> | null = null;

const server = serve(
  {
    fetch: app.fetch,
    hostname: host,
    port,
  },
  (info) => {
    logStructured({
      level: "info",
      event: "server_ready",
      message: `Arka uç hazır: http://${info.address}:${info.port}`,
    });
    void ensureRagSidecar().then((ok) => {
      logStructured({
        level: ok ? "info" : "warn",
        event: "rag_sidecar_init",
        message: ok
          ? `Python RAG yan servisi hazır: ${RAG_SIDECAR_URL}`
          : "Python RAG yok; Node SQLite FTS kullanılacak.",
      });
    });
    checkDueRecurringTasks(db);
    recurringTimer = setInterval(() => {
      try {
        checkDueRecurringTasks(db);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logStructured({
          level: "error",
          event: "recurring_task_check_failed",
          message,
        });
        try {
          createNotification(db, {
            kind: "error",
            title: "Tekrarlayan görev kontrolü başarısız",
            body: message.slice(0, 140),
            sourceType: "recurring",
            sourceId: null,
          });
        } catch {
          // yoksay
        }
      }
      void checkAndRecoverRagSidecar().catch(() => undefined);
    }, 60_000);
  },
);

if ("requestTimeout" in server) {
  server.requestTimeout = 0;
}
if ("setTimeout" in server && typeof server.setTimeout === "function") {
  server.setTimeout(0);
}
if ("keepAliveTimeout" in server) {
  server.keepAliveTimeout = 65_000;
}

function shutdown() {
  if (recurringTimer) {
    clearInterval(recurringTimer);
    recurringTimer = null;
  }
  stopRagSidecar();
  stopEmbeddedOtlpReceiver();
  server.close();
  db.close();
  void shutdownOpenTelemetry()
    .catch(() => undefined)
    .finally(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
