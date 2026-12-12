// Sessions owns durable IDs and provider associations; providers own native metadata and history.
import type { Session } from "@sessions/model";
import type { EntityGroup } from "@/shared/entityGroup";
import { getStateDatabase } from "@/server/database";
import { toSessionWorktree } from "./worktrees";

/** Every stored Session, or only those with these public IDs. */
export async function readSessions(ids?: readonly string[]): Promise<Session[]> {
  const db = await getStateDatabase();
  const where = ids ? db`WHERE session_id IN ${db(ids)}` : db``;
  return (
    await db<SessionRow[]>`SELECT * FROM sessions LEFT JOIN worktrees USING (session_id) ${where}`
  ).map(sessionFromRow);
}

export async function readSession(id: string): Promise<Session | undefined> {
  const db = await getStateDatabase();
  const [row] = await db<SessionRow[]>`
    SELECT * FROM sessions LEFT JOIN worktrees USING (session_id) WHERE session_id = ${id}
  `;
  return row ? sessionFromRow(row) : undefined;
}

export async function insertSession(
  session: Pick<Session, "id" | "createdAt" | "artifactPath">,
): Promise<void> {
  const db = await getStateDatabase();
  await db`
    INSERT INTO sessions (session_id, artifact_path, created_at)
    VALUES (${session.id}, ${session.artifactPath ?? null}, ${session.createdAt.getTime()})
  `;
}

/** Records the session's native history once, returning the stored association. */
export async function setSessionProvider(
  id: string,
  provider: NonNullable<Session["provider"]>,
): Promise<NonNullable<Session["provider"]>> {
  const db = await getStateDatabase();
  const nativeId = provider.sessionId && provider.sessionId !== id ? provider.sessionId : null;
  await db`INSERT INTO sessions (session_id, provider_id, native_id, created_at)
    VALUES (${id}, ${provider.id}, ${nativeId}, ${Date.now()})
    ON CONFLICT(session_id) DO UPDATE SET
      provider_id = excluded.provider_id, native_id = excluded.native_id
    WHERE sessions.provider_id IS NULL`;
  const persisted = await readSession(id);
  if (
    persisted?.provider?.id !== provider.id ||
    (persisted.provider.sessionId ?? id) !== (nativeId ?? id)
  ) {
    throw new Error("Session already uses a different provider history.");
  }
  return persisted.provider;
}

/** Group a session, claiming its record first when it's an imported history. */
export async function setSessionGroup(
  session: Pick<Session, "id" | "createdAt" | "provider">,
  group: EntityGroup,
): Promise<void> {
  const db = await getStateDatabase();
  const nativeId = session.provider?.sessionId ?? null;
  await db`INSERT INTO sessions (session_id, provider_id, native_id, created_at, group_name)
    VALUES (${session.id}, ${session.provider?.id ?? null}, ${nativeId},
      ${session.createdAt.getTime()}, ${group})
    ON CONFLICT(session_id) DO UPDATE SET group_name = excluded.group_name`;
}

/** The sessions filed under `group`, or under any group when it's omitted. */
export async function readGroupedSessionIds(group?: NonNullable<EntityGroup>): Promise<string[]> {
  const db = await getStateDatabase();
  const rows = await db<Pick<SessionRow, "session_id">[]>`
    SELECT session_id FROM sessions WHERE group_name = COALESCE(${group ?? null}, group_name)
  `;
  return rows.map((row) => row.session_id);
}

export async function deleteSessionRecord(id: string): Promise<void> {
  const db = await getStateDatabase();
  await db`DELETE FROM sessions WHERE session_id = ${id}`;
}

type SessionRow = {
  session_id: string;
  provider_id: string | null;
  native_id: string | null;
  artifact_path: string | null;
  created_at: number;
  group_name: EntityGroup;
  worktree_path: string | null;
  worktree_branch: string | null;
  worktree_base_branch: string | null;
};

function sessionFromRow(row: SessionRow): Session {
  const worktree = toSessionWorktree(row);
  return {
    id: row.session_id,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.created_at),
    ...(row.provider_id
      ? {
          provider: { id: row.provider_id, ...(row.native_id ? { sessionId: row.native_id } : {}) },
        }
      : {}),
    ...(row.artifact_path ? { artifactPath: row.artifact_path } : {}),
    ...(worktree ? { worktree } : {}),
    ...(row.group_name ? { group: row.group_name } : {}),
  };
}
