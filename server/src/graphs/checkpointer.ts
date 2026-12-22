import type { RunnableConfig } from "@langchain/core/runnables";
import {
  BaseCheckpointSaver,
  WRITES_IDX_MAP,
  compareWritesSortKeys,
  writesSortKey,
  type ChannelVersions,
  type Checkpoint,
  type CheckpointListOptions,
  type CheckpointMetadata,
  type CheckpointPendingWrite,
  type CheckpointTuple,
  type PendingWrite,
} from "@langchain/langgraph-checkpoint";
import type { SerializerProtocol } from "@langchain/langgraph-checkpoint";
import type { AppDatabase } from "../db.ts";

type CheckpointRow = {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  parent_checkpoint_id: string | null;
  type: string;
  checkpoint: Uint8Array;
  metadata_type: string;
  metadata: Uint8Array;
};

type WriteRow = {
  task_id: string;
  idx: number;
  channel: string;
  type: string;
  value: Uint8Array;
  task_path: string;
};

function toUint8Array(value: Uint8Array | Buffer | string): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }
  return Buffer.from(value);
}

function matchesMetadataFilter(
  metadata: CheckpointMetadata | undefined,
  filter: Record<string, unknown> | undefined,
): boolean {
  if (!filter || Object.keys(filter).length === 0) {
    return true;
  }
  if (!metadata || typeof metadata !== "object") {
    return false;
  }
  const metaRecord = metadata as Record<string, unknown>;
  for (const [key, expected] of Object.entries(filter)) {
    if (metaRecord[key] !== expected) {
      return false;
    }
  }
  return true;
}

export type CheckpointSummary = {
  threadId: string;
  checkpointNs: string;
  checkpointId: string;
  parentCheckpointId: string | null;
  step: number | null;
  source: string | null;
  ts: string | null;
};

/**
 * LangGraph BaseCheckpointSaver implementation backed by the app's existing
 * `node:sqlite` (DatabaseSync) connection — zero native addon dependencies.
 */
export class NodeSqliteCheckpointer extends BaseCheckpointSaver {
  private readonly db: AppDatabase;

  constructor(db: AppDatabase, serde?: SerializerProtocol) {
    super(serde);
    this.db = db;
  }

  private async loadPendingWrites(
    threadId: string,
    checkpointNs: string,
    checkpointId: string,
  ): Promise<CheckpointPendingWrite[]> {
    const rows = this.db
      .prepare(
        `SELECT task_id, idx, channel, type, value, task_path
         FROM lg_checkpoint_writes
         WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`,
      )
      .all(threadId, checkpointNs, checkpointId) as WriteRow[];

    rows.sort((a, b) =>
      compareWritesSortKeys(
        writesSortKey(a.task_path ?? "", a.task_id, a.idx),
        writesSortKey(b.task_path ?? "", b.task_id, b.idx),
      ),
    );

    const pendingWrites: CheckpointPendingWrite[] = [];
    for (const row of rows) {
      const deserialized = await this.serde.loadsTyped(row.type, toUint8Array(row.value));
      pendingWrites.push([row.task_id, row.channel, deserialized]);
    }
    return pendingWrites;
  }

  private async rowToTuple(row: CheckpointRow): Promise<CheckpointTuple> {
    const checkpoint = (await this.serde.loadsTyped(
      row.type,
      toUint8Array(row.checkpoint),
    )) as Checkpoint;
    const metadata = (await this.serde.loadsTyped(
      row.metadata_type,
      toUint8Array(row.metadata),
    )) as CheckpointMetadata;
    const pendingWrites = await this.loadPendingWrites(
      row.thread_id,
      row.checkpoint_ns,
      row.checkpoint_id,
    );

    const tuple: CheckpointTuple = {
      config: {
        configurable: {
          thread_id: row.thread_id,
          checkpoint_ns: row.checkpoint_ns,
          checkpoint_id: row.checkpoint_id,
        },
      },
      checkpoint,
      metadata,
      pendingWrites,
    };

    if (row.parent_checkpoint_id) {
      tuple.parentConfig = {
        configurable: {
          thread_id: row.thread_id,
          checkpoint_ns: row.checkpoint_ns,
          checkpoint_id: row.parent_checkpoint_id,
        },
      };
    }

    return tuple;
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) {
      return undefined;
    }
    const checkpointNs = (config.configurable?.checkpoint_ns as string | undefined) ?? "";
    const checkpointId = config.configurable?.checkpoint_id as string | undefined;

    const row = checkpointId
      ? (this.db
          .prepare(
            `SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata_type, metadata
             FROM lg_checkpoints
             WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`,
          )
          .get(threadId, checkpointNs, checkpointId) as CheckpointRow | undefined)
      : (this.db
          .prepare(
            `SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata_type, metadata
             FROM lg_checkpoints
             WHERE thread_id = ? AND checkpoint_ns = ?
             ORDER BY checkpoint_id DESC
             LIMIT 1`,
          )
          .get(threadId, checkpointNs) as CheckpointRow | undefined);

    if (!row) {
      return undefined;
    }
    return this.rowToTuple(row);
  }

  async *list(
    config: RunnableConfig,
    options?: CheckpointListOptions,
  ): AsyncGenerator<CheckpointTuple> {
    const threadId = config.configurable?.thread_id as string | undefined;
    const checkpointNs = config.configurable?.checkpoint_ns as string | undefined;
    const beforeId = options?.before?.configurable?.checkpoint_id as string | undefined;

    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (threadId !== undefined) {
      conditions.push("thread_id = ?");
      params.push(threadId);
    }
    if (checkpointNs !== undefined) {
      conditions.push("checkpoint_ns = ?");
      params.push(checkpointNs);
    }
    if (beforeId !== undefined) {
      conditions.push("checkpoint_id < ?");
      params.push(beforeId);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata_type, metadata
         FROM lg_checkpoints
         ${where}
         ORDER BY checkpoint_id DESC`,
      )
      .all(...params) as CheckpointRow[];

    let yielded = 0;
    for (const row of rows) {
      const tuple = await this.rowToTuple(row);
      if (!matchesMetadataFilter(tuple.metadata, options?.filter)) {
        continue;
      }
      yield tuple;
      yielded += 1;
      if (options?.limit !== undefined && yielded >= options.limit) {
        break;
      }
    }
  }

  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    _newVersions: ChannelVersions,
  ): Promise<RunnableConfig> {
    const threadId = config.configurable?.thread_id as string | undefined;
    if (!threadId) {
      throw new Error("NodeSqliteCheckpointer.put requires config.configurable.thread_id");
    }
    const checkpointNs = (config.configurable?.checkpoint_ns as string | undefined) ?? "";
    const parentCheckpointId = (config.configurable?.checkpoint_id as string | undefined) ?? null;

    const [type, serializedCheckpoint] = await this.serde.dumpsTyped(checkpoint);
    const [metadataType, serializedMetadata] = await this.serde.dumpsTyped(metadata);

    this.db
      .prepare(
        `INSERT OR REPLACE INTO lg_checkpoints (
           thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
           type, checkpoint, metadata_type, metadata
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        threadId,
        checkpointNs,
        checkpoint.id,
        parentCheckpointId,
        type,
        serializedCheckpoint,
        metadataType,
        serializedMetadata,
      );

    return {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: checkpointNs,
        checkpoint_id: checkpoint.id,
      },
    };
  }

  async putWrites(
    config: RunnableConfig,
    writes: PendingWrite[],
    taskId: string,
    taskPath = "",
  ): Promise<void> {
    const threadId = config.configurable?.thread_id as string | undefined;
    const checkpointId = config.configurable?.checkpoint_id as string | undefined;
    if (!threadId || !checkpointId) {
      throw new Error(
        "NodeSqliteCheckpointer.putWrites requires config.configurable.thread_id and checkpoint_id",
      );
    }
    const checkpointNs = (config.configurable?.checkpoint_ns as string | undefined) ?? "";

    const overwriteAll = writes.every(([channel]) => WRITES_IDX_MAP[channel] !== undefined);
    const sql = overwriteAll
      ? `INSERT OR REPLACE INTO lg_checkpoint_writes (
           thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, type, value, task_path
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      : `INSERT OR IGNORE INTO lg_checkpoint_writes (
           thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, type, value, task_path
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    const stmt = this.db.prepare(sql);

    for (let i = 0; i < writes.length; i++) {
      const [channel, value] = writes[i];
      const idx = WRITES_IDX_MAP[channel] ?? i;
      const [type, serializedValue] = await this.serde.dumpsTyped(value);
      stmt.run(
        threadId,
        checkpointNs,
        checkpointId,
        taskId,
        idx,
        channel,
        type,
        serializedValue,
        taskPath,
      );
    }
  }

  async deleteThread(threadId: string): Promise<void> {
    this.db.prepare("DELETE FROM lg_checkpoint_writes WHERE thread_id = ?").run(threadId);
    this.db.prepare("DELETE FROM lg_checkpoints WHERE thread_id = ?").run(threadId);
  }

  async listThreadSummaries(threadId: string, limit = 50): Promise<CheckpointSummary[]> {
    const summaries: CheckpointSummary[] = [];
    for await (const tuple of this.list({ configurable: { thread_id: threadId } }, { limit })) {
      const meta = tuple.metadata as Record<string, unknown> | undefined;
      summaries.push({
        threadId,
        checkpointNs: String(tuple.config.configurable?.checkpoint_ns ?? ""),
        checkpointId: tuple.checkpoint.id,
        parentCheckpointId: (tuple.parentConfig?.configurable?.checkpoint_id as string | undefined) ?? null,
        step: typeof meta?.step === "number" ? meta.step : null,
        source: typeof meta?.source === "string" ? meta.source : null,
        ts: tuple.checkpoint.ts ?? null,
      });
    }
    return summaries;
  }
}

const checkpointerCache = new WeakMap<AppDatabase, NodeSqliteCheckpointer>();

export function getSqliteCheckpointer(db: AppDatabase): NodeSqliteCheckpointer {
  let instance = checkpointerCache.get(db);
  if (!instance) {
    instance = new NodeSqliteCheckpointer(db);
    checkpointerCache.set(db, instance);
  }
  return instance;
}
