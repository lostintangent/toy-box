// Persisted ownership and lifetime policy for worker sessions.

import { sessionFile } from "@files/model";
import { smallJsonSchema } from "@/shared/smallJson";
import type { Worker, WorkerOwner } from "../model";

/** Construct a reserved identity without starting a Session or publishing active work. */
export function createWorker<
  Input extends WorkerOwner & Pick<Worker, "ephemeral" | "name"> & { metadata?: unknown },
>(input: Input, sessionId: string = crypto.randomUUID()) {
  return {
    ...input,
    metadata: input.metadata === undefined ? undefined : smallJsonSchema.parse(input.metadata),
    sessionId,
    createdAt: new Date().toISOString(),
  };
}

/** Worker persistence that owners can compose into their own transactions. */
export class WorkerDatabase {
  constructor(private readonly db: Bun.SQL) {}

  async get<Type extends Worker["type"] = Worker["type"]>(
    sessionId: string,
    scope?: Type | Extract<WorkerOwner, { type: Type }>,
  ): Promise<Extract<Worker, { type: Type }> | null> {
    const owner = scope ? this.db`AND ${scopePredicate(this.db, scope)}` : this.db``;
    const [row] = await this.db<WorkerRow[]>`
      SELECT * FROM workers WHERE session_id = ${sessionId} ${owner}
    `;
    return row ? (workerFromRow(row) as Extract<Worker, { type: Type }>) : null;
  }

  async list<Type extends Worker["type"]>(
    scope: Type | Extract<WorkerOwner, { type: Type }>,
  ): Promise<Extract<Worker, { type: Type }>[]> {
    const rows = await this.db<WorkerRow[]>`
      SELECT * FROM workers WHERE ${scopePredicate(this.db, scope)}
      ORDER BY created_at DESC, session_id
    `;
    return rows.map((row) => workerFromRow(row) as Extract<Worker, { type: Type }>);
  }

  /** Each Worker's Session and the Session that directly parents it, without decoding details. */
  async listParents() {
    return this.db<{ sessionId: string; parentSessionId: string | null }[]>`
      SELECT session_id AS "sessionId", parent_session_id AS "parentSessionId" FROM workers
      ORDER BY created_at DESC, session_id
    `;
  }

  /** Construction validates metadata before admission can publish or persist the Worker. */
  async create(worker: Worker): Promise<void> {
    const row = {
      session_id: worker.sessionId,
      created_at: Date.parse(worker.createdAt),
      worker_type: worker.type,
      ...workerColumns(worker),
      ephemeral: worker.ephemeral ? 1 : 0,
      name: worker.name,
      metadata: worker.metadata === undefined ? null : JSON.stringify(worker.metadata),
    };
    await this.db`INSERT INTO workers ${this.db(row)}`;
  }

  async update(
    sessionId: string,
    details: Pick<Worker, "name"> & { metadata?: unknown },
  ): Promise<boolean> {
    const fields = {
      name: details.name,
      metadata: Object.hasOwn(details, "metadata")
        ? serializeWorkerMetadata(details.metadata)
        : undefined,
    };
    const rows = await this.db<{ session_id: string }[]>`
      UPDATE workers SET ${this.db(fields)} WHERE session_id = ${sessionId}
      RETURNING session_id
    `;
    return rows.length > 0;
  }

  async delete(sessionId: string): Promise<boolean> {
    const rows = await this.db<{ session_id: string }[]>`
      DELETE FROM workers WHERE session_id = ${sessionId} RETURNING session_id
    `;
    return rows.length > 0;
  }

  /** Initialize absent metadata without replacing a result or recreating deleted ownership. */
  async initializeMetadata(
    sessionId: string,
    type: Worker["type"],
    metadata: unknown,
  ): Promise<boolean> {
    const rows = await this.db<WorkerSessionIdRow[]>`
      UPDATE workers
      SET metadata = ${serializeWorkerMetadata(metadata)}
      WHERE session_id = ${sessionId} AND worker_type = ${type} AND metadata IS NULL
      RETURNING session_id
    `;
    return rows.length > 0;
  }

  /** The Workers of a parent Session, including its file Workers. */
  async listChildIds(parentSessionId: string): Promise<string[]> {
    const rows = await this.db<WorkerSessionIdRow[]>`
      SELECT session_id FROM workers
      WHERE parent_session_id = ${parentSessionId}
      ORDER BY session_id
    `;
    return rows.map((row) => row.session_id);
  }

  /** Ephemeral Workers cannot outlive their process-local supervisor. */
  async listEphemeralIds(): Promise<string[]> {
    const rows = await this.db<WorkerSessionIdRow[]>`
      SELECT session_id FROM workers WHERE ephemeral = 1 ORDER BY session_id
    `;
    return rows.map((row) => row.session_id);
  }
}

function workerColumns(worker: WorkerOwner) {
  switch (worker.type) {
    case "session":
      return { parent_session_id: worker.parentSessionId };
    case "file":
      return { parent_session_id: worker.file.sessionId, file_path: worker.file.path };
    case "app":
      return { app_id: worker.appId };
    case "channel":
      return { channel_id: worker.channelId };
    case "inbox":
      return {};
  }
}

/** The table's checks make an app, channel or file path exclusive to its kind, so only the
 *  session and Inbox scopes name one. */
function scopePredicate(db: Bun.SQL, scope: Worker["type"] | WorkerOwner) {
  if (typeof scope === "string") return db`worker_type = ${scope}`;
  switch (scope.type) {
    case "session":
      return db`worker_type = 'session' AND parent_session_id = ${scope.parentSessionId}`;
    case "file":
      return db`parent_session_id = ${scope.file.sessionId} AND file_path = ${scope.file.path}`;
    case "app":
      return db`app_id = ${scope.appId}`;
    case "channel":
      return db`channel_id = ${scope.channelId}`;
    case "inbox":
      return db`worker_type = 'inbox'`;
  }
}

function serializeWorkerMetadata(metadata: unknown): string | null {
  return metadata === undefined ? null : JSON.stringify(smallJsonSchema.parse(metadata));
}

function workerFromRow(row: WorkerRow): Worker {
  // SQLite enforces valid JSON. Write limits must not prevent reading or deleting old records.
  const metadata: Worker["metadata"] = row.metadata === null ? undefined : JSON.parse(row.metadata);
  const common = {
    sessionId: row.session_id,
    createdAt: new Date(row.created_at).toISOString(),
    ephemeral: row.ephemeral === 1,
    ...(row.name ? { name: row.name } : {}),
    ...(metadata === undefined ? {} : { metadata }),
  };
  switch (row.worker_type) {
    case "session":
      return { ...common, type: "session", parentSessionId: row.parent_session_id! };
    case "file":
      return {
        ...common,
        type: "file",
        file: sessionFile(row.parent_session_id!, row.file_path!),
      };
    case "app":
      return { ...common, type: "app", appId: row.app_id! };
    case "channel":
      return { ...common, type: "channel", channelId: row.channel_id! };
    case "inbox":
      return { ...common, type: "inbox" };
  }
}

type WorkerRow = {
  session_id: string;
  created_at: number;
  worker_type: Worker["type"];
  parent_session_id: string | null;
  file_path: string | null;
  app_id: string | null;
  channel_id: string | null;
  ephemeral: number;
  name: string | null;
  metadata: string | null;
};

type WorkerSessionIdRow = { session_id: string };
