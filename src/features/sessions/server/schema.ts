/** The versions of the tables owned by Sessions, in order. To change a table,
 * append a version. */
export default [
  `
    CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY,
      provider_id TEXT,
      native_id TEXT,
      created_at INTEGER NOT NULL,
      artifact_path TEXT,
      CHECK (provider_id IS NOT NULL OR native_id IS NULL)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS session_native_identity
      ON sessions (provider_id, COALESCE(native_id, session_id));

    CREATE TABLE IF NOT EXISTS worktrees (
      session_id           TEXT PRIMARY KEY,
      worktree_path        TEXT NOT NULL,
      worktree_branch      TEXT NOT NULL,
      worktree_base_branch TEXT NOT NULL,
      lines_added          INTEGER,
      lines_removed        INTEGER
    );
  `,
  `
    ALTER TABLE worktrees DROP COLUMN lines_added;
    ALTER TABLE worktrees DROP COLUMN lines_removed;
  `,
  `
    ALTER TABLE sessions ADD COLUMN group_name TEXT CHECK (group_name IN ('pinned', 'archived'));
  `,
];
