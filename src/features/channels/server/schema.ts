/** The versions of the tables owned by Channels, in order. To change a table,
 * append a version. */
export default [
  `
    CREATE TABLE IF NOT EXISTS channels (
      id              TEXT PRIMARY KEY,
      name            TEXT NOT NULL,
      purpose         TEXT,
      directory       TEXT,
      model           TEXT NOT NULL CHECK (json_valid(model)),
      tasks           TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tasks)),
      preview         TEXT CHECK (preview IS NULL OR json_valid(preview)),
      latest_sequence INTEGER NOT NULL DEFAULT 0
        CHECK (typeof(latest_sequence) = 'integer' AND latest_sequence >= 0),
      revision        INTEGER NOT NULL DEFAULT 0
        CHECK (typeof(revision) = 'integer' AND revision >= 0),
      seen_through    INTEGER NOT NULL DEFAULT 0
        CHECK (typeof(seen_through) = 'integer' AND seen_through >= 0),
      request_sequence INTEGER,
      completed_sequence INTEGER,
      updated_at      TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_channels_updated_at
      ON channels(updated_at DESC, id);

    CREATE TABLE IF NOT EXISTS channel_messages (
      id                   TEXT PRIMARY KEY,
      channel_id           TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      sequence             INTEGER NOT NULL
        CHECK (typeof(sequence) = 'integer' AND sequence > 0),
      sender_type          TEXT NOT NULL CHECK (sender_type IN ('user', 'agent', 'system')),
      sender_agent_id      TEXT,
      content              TEXT NOT NULL
        CHECK (sender_type <> 'system' OR json_valid(content)),
      request              INTEGER NOT NULL DEFAULT 0 CHECK (request IN (0, 1)),
      attachments          TEXT CHECK (
        attachments IS NULL OR (sender_type <> 'system' AND json_valid(attachments))
      ),
      timestamp            TEXT NOT NULL,
      CHECK (request = 0 OR (sender_type = 'agent' AND sender_agent_id = channel_id)),
      CHECK (
        (sender_type = 'agent' AND sender_agent_id IS NOT NULL) OR
        (sender_type <> 'agent' AND sender_agent_id IS NULL)
      ),
      UNIQUE(channel_id, sequence)
    );

    CREATE INDEX IF NOT EXISTS idx_channel_messages_sender
      ON channel_messages(channel_id, sender_type, sequence);

    CREATE TABLE IF NOT EXISTS channel_message_reactions (
      channel_id       TEXT NOT NULL,
      message_sequence INTEGER NOT NULL,
      agent_id         TEXT NOT NULL,
      reaction         TEXT NOT NULL
        CHECK (reaction IN ('done', 'agree', 'celebrate', 'love', 'laugh')),
      PRIMARY KEY(channel_id, message_sequence, agent_id),
      FOREIGN KEY(channel_id, message_sequence)
        REFERENCES channel_messages(channel_id, sequence) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS channel_artifacts (
      channel_id           TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      kind                 TEXT NOT NULL CHECK (kind IN ('session', 'machine')),
      session_id           TEXT,
      path                 TEXT NOT NULL,
      title                TEXT NOT NULL,
      created_at           TEXT NOT NULL,
      CHECK (
        (kind = 'session' AND session_id IS NOT NULL) OR
        (kind = 'machine' AND session_id IS NULL)
      )
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_artifacts_machine
      ON channel_artifacts(channel_id, path) WHERE kind = 'machine';

    CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_artifacts_session
      ON channel_artifacts(channel_id, session_id, path) WHERE kind = 'session';

    CREATE INDEX IF NOT EXISTS idx_channel_artifacts_channel
      ON channel_artifacts(channel_id, created_at, kind, session_id, path);

    CREATE TABLE IF NOT EXISTS channel_routines (
      id          TEXT PRIMARY KEY,
      channel_id  TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      title       TEXT NOT NULL,
      schedule    TEXT NOT NULL,
      prompt      TEXT NOT NULL,
      next_at     TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_channel_routines_next_at
      ON channel_routines(next_at);
  `,
  `
    ALTER TABLE channel_messages
      ADD COLUMN replies TEXT CHECK (replies IS NULL OR (request = 1 AND json_valid(replies)));
  `,
  `
    ALTER TABLE channels
      ADD COLUMN bookmarks TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(bookmarks));
  `,
  `
    DROP INDEX IF EXISTS idx_channel_messages_sender;
  `,
  `
    ALTER TABLE channels ADD COLUMN avatar TEXT CHECK (avatar IS NULL OR json_valid(avatar));
  `,
  // Task owners become actors: each nested ownerId, one at a time, turns into the user or an agent.
  `
    WITH RECURSIVE
      owners AS (
        SELECT channels.id, tree.path, tree.fullkey, tree.atom,
          row_number() OVER (PARTITION BY channels.id ORDER BY tree.id) AS step
        FROM channels, json_tree(channels.tasks) AS tree
        WHERE tree.key = 'ownerId'
      ),
      rewritten (id, step, tasks) AS (
        SELECT id, 0, tasks FROM channels WHERE id IN (SELECT id FROM owners)
        UNION ALL
        SELECT rewritten.id, owners.step, json_remove(
          json_set(rewritten.tasks, owners.path || '.owner', CASE owners.atom
            WHEN 'user' THEN json_object('type', 'user')
            ELSE json_object('type', 'agent', 'agentId', owners.atom) END),
          owners.fullkey)
        FROM rewritten
        JOIN owners ON owners.id = rewritten.id AND owners.step = rewritten.step + 1
      )
    UPDATE channels
    SET tasks = (
      SELECT tasks FROM rewritten WHERE rewritten.id = channels.id ORDER BY step DESC LIMIT 1
    )
    WHERE id IN (SELECT id FROM owners);
  `,
  `
    ALTER TABLE channels ADD COLUMN group_name TEXT CHECK (group_name IN ('pinned', 'archived'));
  `,
  // Full-text search over user and agent messages, which are never updated. The index is keyed by
  // each message's implicit rowid, so a version that rebuilds channel_messages must also rebuild it.
  `
    CREATE VIEW channel_message_text AS
      SELECT rowid, content FROM channel_messages WHERE sender_type <> 'system';

    CREATE VIRTUAL TABLE channel_message_search USING fts5(
      content,
      content = 'channel_message_text',
      content_rowid = 'rowid',
      tokenize = 'porter unicode61'
    );

    INSERT INTO channel_message_search(channel_message_search) VALUES ('rebuild');

    CREATE TRIGGER channel_message_search_insert AFTER INSERT ON channel_messages
    WHEN new.sender_type <> 'system' BEGIN
      INSERT INTO channel_message_search(rowid, content) VALUES (new.rowid, new.content);
    END;

    CREATE TRIGGER channel_message_search_delete AFTER DELETE ON channel_messages
    WHEN old.sender_type <> 'system' BEGIN
      INSERT INTO channel_message_search(channel_message_search, rowid, content)
        VALUES ('delete', old.rowid, old.content);
    END;
  `,
  // Each attachment becomes an object, which can carry an image's size beside its name.
  `
    UPDATE channel_messages
    SET attachments = (
      SELECT json_group_array(json_object('name', value))
      FROM (SELECT value FROM json_each(channel_messages.attachments) ORDER BY key)
    )
    WHERE attachments IS NOT NULL;
  `,
  // A Channel's open request derives from the user's latest post, which this index finds directly.
  `
    ALTER TABLE channels DROP COLUMN request_sequence;
    CREATE INDEX idx_channel_messages_user ON channel_messages(channel_id, sequence)
      WHERE sender_type = 'user';
  `,
  async (db: Bun.SQL) => {
    // The earlier fork release stored threads before main reached schema version 10.
    const [legacy] = await db`
      SELECT 1 FROM pragma_table_info('channel_messages') WHERE name = 'goal_root'
    `;
    if (legacy) {
      await db`ALTER TABLE channel_thread_reads RENAME TO channel_thread_reads_legacy`;
      await db`DROP INDEX idx_channel_messages_thread`;
    } else {
      await db.unsafe(`
        ALTER TABLE channel_messages
          ADD COLUMN thread_root_sequence INTEGER
          CHECK (thread_root_sequence IS NULL OR (sender_type <> 'system' AND thread_root_sequence <> sequence));

        ALTER TABLE channel_messages
          ADD COLUMN also_post_to_channel INTEGER NOT NULL DEFAULT 0
          CHECK (
            also_post_to_channel IN (0, 1) AND
            (also_post_to_channel = 0 OR thread_root_sequence IS NOT NULL)
          );
      `);
    }
    await db.unsafe(`
      CREATE INDEX idx_channel_thread_replies
        ON channel_messages(channel_id, thread_root_sequence, sequence)
        WHERE thread_root_sequence IS NOT NULL;

      CREATE TABLE channel_thread_reads (
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        root_sequence INTEGER NOT NULL,
        seen_through INTEGER NOT NULL
          CHECK (typeof(seen_through) = 'integer' AND seen_through >= root_sequence),
        PRIMARY KEY(channel_id, root_sequence),
        FOREIGN KEY(channel_id, root_sequence)
          REFERENCES channel_messages(channel_id, sequence) ON DELETE CASCADE
      );
    `);
    if (legacy) {
      await db`
        INSERT INTO channel_thread_reads (channel_id, root_sequence, seen_through)
        SELECT channel_id, root_sequence, max(root_sequence, seen_through)
        FROM channel_thread_reads_legacy
      `;
      await db`DROP TABLE channel_thread_reads_legacy`;
    }
  },
] as const;
