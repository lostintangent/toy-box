// Shared application database.
//
// Opens a single SQLite connection at ~/.toy-box/toy-box.sqlite and migrates it
// on startup, so every reader can await it. Each feature's `server/schema.ts`
// default-exports its schema: an ordered list of versions that builds its
// tables. The `feature_schemas` table records which version of each feature's
// schema is installed, by folder name.
// This module owns the connection, its pragmas, and discovering those schemas.
//
// To change a feature's tables, append a version to its schema. Never edit or
// reorder one that has shipped. Versions run with foreign keys enforced, so
// rebuilding a referenced table in one would cascade into its rows.

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { byFeature } from "@/shared/features";
import { getProcessValue } from "@/shared/server/processState";

export type SchemaVersion = string | ((transaction: Bun.SQL) => Promise<void>);

const featureSchemas = byFeature(
  import.meta.glob<readonly SchemaVersion[]>("../features/*/server/schema.ts", {
    eager: true,
    import: "default",
  }),
);

// The connection is published as a promise, so no reader can see it mid-migration.
const state = getProcessValue<{ database?: Promise<Bun.SQL> }>("state-database", () => ({}));

export function getStateDatabase(): Promise<Bun.SQL> {
  return (state.database ??= openDatabase(join(homedir(), ".toy-box", "toy-box.sqlite")));
}

/** Serve a connection as the state database, as tests do with their own. */
export function setStateDatabase(db: Bun.SQL): void {
  state.database = Promise.resolve(db);
}

/** Run an operation atomically. Bun queues overlapping transactions on the
 * shared connection, but any query issued while one is open joins it. Await
 * only database calls inside, so unrelated work never lands in a transaction. */
export function inStateTransaction<Result>(
  db: Bun.SQL,
  operation: (transaction: Bun.SQL) => Promise<Result>,
): Promise<Result> {
  return db.begin("IMMEDIATE", operation);
}

/** Install each feature schema's versions that this database hasn't run yet,
 * one feature per transaction, and record the version it reached. The record
 * never moves backwards, so an older Toy Box can't make a newer one rerun its
 * versions. */
export async function migrate(
  db: Bun.SQL,
  featureSchemas: Record<string, readonly SchemaVersion[]>,
): Promise<void> {
  await db`
    CREATE TABLE IF NOT EXISTS feature_schemas (
      name    TEXT PRIMARY KEY,
      version INTEGER NOT NULL
    )
  `;

  for (const [name, versions] of Object.entries(featureSchemas)) {
    await inStateTransaction(db, async (transaction) => {
      const [recorded] = await transaction<{ version: number }[]>`
        SELECT version FROM feature_schemas WHERE name = ${name}
      `;
      for (const version of versions.slice(recorded?.version ?? 0)) {
        if (typeof version === "string") await transaction.unsafe(version);
        else await version(transaction);
      }
      await transaction`
        INSERT INTO feature_schemas (name, version) VALUES (${name}, ${versions.length})
        ON CONFLICT (name) DO UPDATE SET version = excluded.version
        WHERE excluded.version > version
      `;
    });
  }
}

/** Create a standalone database connection for tests that need isolated state. */
export function createTestDatabase(path = ":memory:"): Promise<Bun.SQL> {
  return openDatabase(path);
}

async function openDatabase(path: string): Promise<Bun.SQL> {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Bun.SQL({ adapter: "sqlite", filename: path, strict: true });
  await db`PRAGMA foreign_keys = ON`;
  if (path !== ":memory:") {
    await db`PRAGMA journal_mode = WAL`;
    await db`PRAGMA synchronous = NORMAL`;
  }
  await migrate(db, featureSchemas);
  return db;
}
