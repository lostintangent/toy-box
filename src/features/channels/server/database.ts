import {
  channelAvatarSchema,
  agentHandleFromName,
  channelAgentMetadataSchema,
  channelTaskSchema,
  applyChannelTaskEdits,
  nameChannelTaskOwners,
  channelTasksComplete,
  reconcileChannelTaskTiming,
  channelSystemMessageContentSchema,
  channelRepliesSchema,
  CHANNEL_LEAD_PROFILE,
  resolveChannelAgentId,
  isForUser,
  isChannelSystemMessage,
  CHANNEL_INBOX_LIMIT,
  type Channel,
  type ChannelCatalogEntry,
  type ChannelEvent,
  type ChannelChanges,
  type ChannelActor,
  type ChannelMemberChanges,
  type ChannelAgentStatus,
  type ChannelArtifact,
  type ChannelCatalog,
  channelMemberIdentity,
  type ChannelMember,
  type ChannelMessage,
  type ChannelConversationMessage,
  type ChannelSystemMessage,
  type ChannelReaction,
  type ChannelThread,
  type ChannelMessageSender,
  type ChannelSystemMessageContent,
  type ChannelTask,
  type ChannelTaskInput,
  type ChannelRoutine,
  type BookmarkChannelMessageInput,
  type CreateChannelInput,
  type EditChannelInput,
  type EditChannelTasksInput,
  type SetChannelRoutineInput,
  type UpdateChannelInput,
} from "@channels/model";
import { reduceChannel } from "@channels/model/reducer";
import { applyPatch } from "@channels/model/changes";
import type { EntityGroup } from "@/shared/entityGroup";
import { previewSchema } from "@/shared/preview";
import { machineFile, sessionFile, workspaceFileId } from "@files/model";
import { createFileServeUrl } from "@files/model/paths";
import { modelConfigurationSchema } from "@providers/model";
import { inStateTransaction } from "@/server/database";
import { nextCronOccurrence } from "@/shared/cron";
import { NotFoundError, RefusalError } from "@/shared/server/http";
import type { Worker } from "@workers/model";
import { WorkerDatabase } from "@workers/server/database";
import {
  channelAgentFromWorker,
  channelMemberFromWorker,
  channelMembersFromWorkers,
  channelRoster,
  isChannelLead,
} from "@channels/model/worker";
import { channelAttachment, channelAvatar, type StoredAttachment } from "./attachments";

import { z } from "zod";

/** A message's attachments, which the Channel keeps in that message's folder. */
const channelAttachmentsSchema = z.array(
  z.object({
    name: z.string().min(1),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
  }),
) satisfies z.ZodType<StoredAttachment[]>;
const channelBookmarksSchema = z.array(z.number().int().positive());
/** How many words a search match's excerpt holds. */
const EXCERPT_WORDS = 24;
/** How many of the lead's newest unread messages an inbox read considers, handoffs included. */
const INBOX_SCAN_LIMIT = 50;
/** A committed public change, with the catalog entry it leaves when it changed any. */
export type ChannelChange = {
  channelId: string;
  events: readonly ChannelEvent[];
  channel?: ChannelCatalogEntry;
};

/** Durable Channels, ordered messages, agent read positions, and shared file references. */
export class ChannelDatabase {
  constructor(private readonly db: Bun.SQL) {}

  /** Each entry's inbox is read in the same instant as the cursors it follows. */
  async listChannels(): Promise<Pick<ChannelCatalog, "channels" | "members">> {
    const [channels, workers] = await inStateTransaction(this.db, async (db) => {
      const [rows, workers] = await Promise.all([
        readChannelRows(db),
        new WorkerDatabase(db).list("channel"),
      ]);
      const channels = await Promise.all(
        rows.map((row) => readCatalogEntry(db, channelMetadataFromRow(row), row)),
      );
      return [channels, workers] as const;
    });
    const channelIds = new Set(channels.map(({ id }) => id));
    return {
      channels,
      members: workers.flatMap((worker) =>
        !channelIds.has(worker.channelId) || isChannelLead(worker)
          ? []
          : [channelMemberIdentity(channelMemberFromWorker(worker))],
      ),
    };
  }

  /** The badge counts each unarchived Channel with an open request once, even after a read. */
  async countWaitingChannels() {
    const [row] = await this.db<{ count: number }[]>`
      SELECT COUNT(*) AS count FROM channels
      WHERE group_name IS NOT 'archived' AND ${openRequestSequence(this.db)} IS NOT NULL
    `;
    return row!.count;
  }

  async createChannel(
    input: CreateChannelInput,
    lead: Extract<Worker, { type: "channel" }>,
  ): Promise<ChannelCatalogEntry> {
    const id = lead.sessionId;
    return inStateTransaction(this.db, async (db) => {
      await db`
        INSERT INTO channels ${db({
          id,
          ...channelColumns(input),
          updated_at: lead.createdAt,
        })}
      `;
      await new WorkerDatabase(db).create(lead);
      const [row] = await readChannelRows(db, id);
      return readCatalogEntry(db, channelMetadataFromRow(row!), row!);
    });
  }

  /** A Channel with the group the user filed it in. */
  async getChannel(
    channelId: string,
  ): Promise<(Channel & Pick<ChannelCatalogEntry, "group">) | null> {
    const [row] = await readChannelRows(this.db, channelId);
    return row ? { ...channelFromRow(row), group: row.group_name } : null;
  }

  async editChannel({ channelId, group, ...changes }: EditChannelInput) {
    return inStateTransaction(this.db, async (db) => {
      const channel = await requireChannel(db, channelId);
      // A group files the Channel in the user's lists, so it's neither activity nor a transcript change.
      if (group !== undefined) {
        await db`UPDATE channels SET group_name = ${group} WHERE id = ${channelId}`;
      }
      return updateChannelFields(db, channel, changes, { type: "user" });
    });
  }

  async deleteChannel(channelId: string): Promise<string[] | null> {
    return inStateTransaction(this.db, async (db) => {
      const workerDatabase = new WorkerDatabase(db);
      const workers = await workerDatabase.list({ type: "channel", channelId });
      for (const worker of workers) await workerDatabase.delete(worker.sessionId);
      const rows = await db<{ id: string }[]>`
        DELETE FROM channels WHERE id = ${channelId} RETURNING id
      `;
      return rows.length ? workers.map(({ sessionId }) => sessionId) : null;
    });
  }

  async markUserSeen(channelId: string, sequence: number) {
    return inStateTransaction(this.db, async (db) => {
      const [row] = await db<ChannelRow[]>`
        UPDATE channels
        SET seen_through = MIN(latest_sequence, MAX(seen_through, ${sequence})),
          revision = revision + 1
        WHERE id = ${channelId} AND seen_through < MIN(latest_sequence, ${sequence})
        RETURNING *, ${openRequestSequence(db)} AS request_sequence
      `;
      if (!row) return null;
      const channel = await readCatalogEntry(db, channelMetadataFromRow(row), row);
      return {
        channelId,
        channel,
        events: [
          {
            type: "read" as const,
            revision: row.revision,
            seenThrough: channel.seenThrough,
          },
        ],
      };
    });
  }

  /** The transcript and human cursor describe the same durable instant. */
  async getSnapshot(channelId: string, messageLimit: number) {
    return inStateTransaction(this.db, async (db) => {
      const [row] = await readChannelRows(db, channelId);
      if (!row) return null;
      const channel = channelFromRow(row);
      const messages = await listMessagesBefore(
        db,
        channelId,
        undefined,
        messageLimit,
        "transcript",
      );
      return {
        channel,
        bookmarks: channelBookmarksSchema.parse(JSON.parse(row.bookmarks)),
        revision: row.revision,
        ...channelRoster(await new WorkerDatabase(db).list({ type: "channel", channelId })),
        messages,
        threads: await listThreads(db, channelId),
        artifacts: await listArtifacts(db, channelId),
        routines: await listRoutines(db, channelId),
      };
    });
  }

  /** The public roster: the Channel's lead and its members. */
  async getRoster(channelId: string) {
    return channelRoster(await new WorkerDatabase(this.db).list({ type: "channel", channelId }));
  }

  /** The Channel's replay position, or undefined once it's gone. */
  async getRevision(channelId: string) {
    return inStateTransaction(this.db, (db) => readRevision(db, channelId));
  }

  async listMembers(channelId: string): Promise<ChannelMember[]> {
    return channelMembersFromWorkers(
      await new WorkerDatabase(this.db).list({ type: "channel", channelId }),
    );
  }

  async getMember(agentId: string) {
    const agent = await getAgent(this.db, agentId);
    return agent?.isLead ? null : agent;
  }

  async getAgent(agentId: string) {
    return getAgent(this.db, agentId);
  }

  async createMember(worker: Extract<Worker, { type: "channel" }>) {
    return inStateTransaction(this.db, async (db) => {
      const channel = await requireChannel(db, worker.channelId);
      await assertMemberNameAvailable(db, worker.channelId, worker.name);
      await new WorkerDatabase(db).create(worker);
      const member = channelMemberFromWorker(worker);
      const change = await appendSystemMessage(db, worker.channelId, {
        type: "member_joined",
        member,
      });
      return { ...(await recordChannelChange(db, channel, [change])), member };
    });
  }

  async updateMember(agentId: string, changes: ChannelMemberChanges) {
    return inStateTransaction(this.db, async (db) => {
      const worker = await requireChannelMemberWorker(db, agentId);
      const { name = worker.name, ...profile } = changes;
      const current = channelAgentMetadataSchema.parse(worker.metadata);
      if (profile.model && profile.model.provider !== current.model?.provider) {
        throw new RefusalError(
          "A member's provider cannot change without losing its session history.",
        );
      }
      const metadata = applyPatch(current, profile);
      const member = channelMemberFromWorker({ ...worker, name }, metadata);
      if (name === worker.name && Bun.deepEquals(metadata, current)) {
        return { channelId: worker.channelId, events: [], member };
      }
      if (name !== worker.name) {
        await assertMemberNameAvailable(db, worker.channelId, name, worker.sessionId);
      }
      await new WorkerDatabase(db).update(worker.sessionId, { name, metadata });
      return {
        member,
        channelId: worker.channelId,
        events: [
          {
            type: "member" as const,
            member,
            revision: await advanceRevision(db, worker.channelId),
          },
        ],
      };
    });
  }

  async markAgentSeen(agentId: string, sequence: number): Promise<void> {
    await inStateTransaction(this.db, async (db) => {
      const worker = await requireChannelWorker(db, agentId);
      const metadata = channelAgentMetadataSchema.parse(worker.metadata);
      if (metadata.seenThrough >= sequence) return;
      await new WorkerDatabase(db).update(worker.sessionId, {
        metadata: { ...metadata, seenThrough: sequence },
      });
    });
  }

  async setWakeCommand(agentId: string, command: string): Promise<void> {
    await inStateTransaction(this.db, async (db) => {
      const worker = await requireChannelWorker(db, agentId);
      const metadata = channelAgentMetadataSchema.parse(worker.metadata);
      await new WorkerDatabase(db).update(agentId, {
        metadata: { ...metadata, wakeCommand: command },
      });
    });
  }

  /** Removes an agent's wake command record, returning the command. */
  async clearWakeCommand(agentId: string) {
    return inStateTransaction(this.db, async (db) => {
      const worker = await new WorkerDatabase(db).get(agentId, "channel");
      if (!worker) return undefined;
      const { wakeCommand, ...metadata } = channelAgentMetadataSchema.parse(worker.metadata);
      if (wakeCommand) await new WorkerDatabase(db).update(agentId, { metadata });
      return wakeCommand;
    });
  }

  async setAgentStatus(agentId: string, status?: ChannelAgentStatus, required = true) {
    return changeAgentStatus(this.db, agentId, status, required);
  }

  /** Clears the agent's status only while it's in one of `states`. */
  async clearAgentStatus(agentId: string, states: readonly ChannelAgentStatus["state"][]) {
    return changeAgentStatus(this.db, agentId, undefined, false, states);
  }

  /** The lead's update, whose ID is its Channel's. */
  async updateChannel(channelId: string, input: UpdateChannelInput) {
    return inStateTransaction(this.db, async (db) =>
      updateChannelFields(db, await requireChannel(db, channelId), input, {
        type: "agent",
        agentId: channelId,
      }),
    );
  }

  async editTasks(channelId: string, { operations }: EditChannelTasksInput) {
    return inStateTransaction(this.db, async (db) => {
      const channel = await requireChannel(db, channelId);
      const written = nameChannelTaskOwners(channel.tasks, (owner) =>
        owner.type === "user" ? "@user" : owner.agentId,
      );
      const edited = await resolveTaskReferences(
        db,
        channel.id,
        applyChannelTaskEdits(written, operations),
      );
      const tasks = reconcileChannelTaskTiming(channel.tasks, edited, new Date().toISOString());
      if (Bun.deepEquals(tasks, channel.tasks)) return recordChannelChange(db, channel, []);
      const events: ChannelEvent[] = [
        { type: "tasks", revision: await advanceRevision(db, channel.id), tasks },
      ];
      if (!channelTasksComplete(channel.tasks) && channelTasksComplete(tasks))
        events.push(await appendSystemMessage(db, channel.id, { type: "tasks_completed" }));
      return recordChannelChange(db, channel, events);
    });
  }

  async deleteMember(agentId: string, actor: ChannelActor) {
    return inStateTransaction(this.db, async (db) => {
      const workers = new WorkerDatabase(db);
      const worker = await workers.get(agentId, "channel");
      if (!worker || isChannelLead(worker)) return null;
      const member = channelMemberFromWorker(worker);
      if (!(await workers.delete(agentId))) return null;
      const channel = await requireChannel(db, member.channelId);
      const change = await appendSystemMessage(db, member.channelId, {
        type: "member_left",
        actor,
        member,
      });
      return { ...(await recordChannelChange(db, channel, [change])), member };
    });
  }

  async listAgents(channelId: string) {
    return (await new WorkerDatabase(this.db).list({ type: "channel", channelId })).map(
      channelAgentFromWorker,
    );
  }

  async listMessagesAfter(
    channelId: string,
    afterSequence = 0,
    limit?: number,
  ): Promise<ChannelMessage[]> {
    const rows = await this.db<ChannelMessageRow[]>`
      SELECT * FROM channel_messages
      WHERE channel_id = ${channelId} AND sequence > ${afterSequence}
      ORDER BY sequence
      LIMIT ${limit ?? -1}
    `;
    return hydrateMessages(this.db, channelId, rows);
  }

  async listMessagesBefore(
    channelId: string,
    beforeSequence?: number,
    limit = 100,
  ): Promise<ChannelMessage[]> {
    return listMessagesBefore(this.db, channelId, beforeSequence, limit);
  }

  /** The 10 user and agent messages that best match any of a query's words, best first. Each has
   *  an excerpt around its matching words and, when someone else wrote the next authored message,
   *  that message's opening as `next`, since the message that settles one rarely repeats its
   *  words. Each word is searched as a quoted phrase, so punctuation narrows a match instead of
   *  reaching FTS5 as syntax. */
  async searchMessages(channelId: string, query: string) {
    const phrases = query
      .split(/[\s"]+/)
      .filter(Boolean)
      .map((word) => `"${word}"`);
    if (!phrases.length) return [];
    const rows = await this.db<
      (Pick<ChannelMessageRow, "sequence" | "sender_agent_id"> & {
        excerpt: string;
        next_sequence: number | null;
        next_sender_agent_id: string | null;
        next_content: string | null;
      })[]
    >`
      SELECT message.sequence, message.sender_agent_id,
        snippet(channel_message_search, 0, '', '', '…', ${EXCERPT_WORDS}) AS excerpt,
        next.sequence AS next_sequence, next.sender_agent_id AS next_sender_agent_id,
        next.content AS next_content
      FROM channel_message_search
      JOIN channel_messages AS message ON message.rowid = channel_message_search.rowid
      LEFT JOIN channel_messages AS next ON next.rowid = (
        SELECT rowid FROM channel_messages
        WHERE channel_id = message.channel_id AND sequence > message.sequence
          AND sender_type <> 'system'
        ORDER BY sequence
        LIMIT 1
      ) AND next.sender_agent_id IS NOT message.sender_agent_id
      WHERE channel_message_search MATCH ${phrases.join(" OR ")}
        AND message.channel_id = ${channelId}
      ORDER BY rank
      LIMIT 10
    `;
    return rows.map((row) => ({
      sequence: row.sequence,
      sender: authoredSender(row.sender_agent_id),
      excerpt: row.excerpt,
      ...(row.next_sequence !== null && {
        next: {
          sequence: row.next_sequence,
          sender: authoredSender(row.next_sender_agent_id),
          excerpt: openingExcerpt(row.next_content!),
        },
      }),
    }));
  }

  /** History and reactions share a revision, so clients can reject an overtaken page. */
  async getHistory(channelId: string, beforeSequence: number) {
    return inStateTransaction(this.db, async (db) => {
      const revision = await readRevision(db, channelId);
      return revision === undefined
        ? null
        : {
            revision,
            messages: await listMessagesBefore(db, channelId, beforeSequence, 100, "transcript"),
          };
    });
  }

  /** A thread's root and replies with their shared revision and independent read position. */
  async getThread(channelId: string, rootSequence: number) {
    return inStateTransaction(this.db, async (db) => {
      const revision = await readRevision(db, channelId);
      if (revision === undefined) return null;
      const root = await readThreadRoot(db, channelId, rootSequence);
      if (!root) return null;
      const rows = await db<ChannelMessageRow[]>`
        SELECT * FROM channel_messages
        WHERE channel_id = ${channelId} AND thread_root_sequence = ${rootSequence}
        ORDER BY sequence
      `;
      const replies = (await hydrateMessages(db, channelId, rows)).filter(
        (message): message is ChannelConversationMessage => !isChannelSystemMessage(message),
      );
      const [thread = emptyThread(rootSequence)] = await listThreads(db, channelId, rootSequence);
      return { revision, root, replies, thread };
    });
  }

  async getThreads(channelId: string) {
    return listThreads(this.db, channelId);
  }

  async getThreadRoot(channelId: string, rootSequence: number) {
    return readThreadRoot(this.db, channelId, rootSequence);
  }

  /** Advances the user's read position in one thread, never beyond a reply actually shown. */
  async markThreadSeen(channelId: string, rootSequence: number, sequence: number) {
    return inStateTransaction(this.db, async (db) => {
      if (!(await readThreadRoot(db, channelId, rootSequence))) return null;
      const [thread = emptyThread(rootSequence)] = await listThreads(db, channelId, rootSequence);
      if (sequence <= thread.seenThrough || thread.replyCount === 0) return { thread };
      const [row] = await db<{ seen_through: number | null }[]>`
        SELECT MAX(sequence) AS seen_through FROM channel_messages
        WHERE channel_id = ${channelId} AND thread_root_sequence = ${rootSequence}
          AND sequence <= ${Math.min(sequence, thread.latestSequence)}
      `;
      if (row?.seen_through === null || row?.seen_through === undefined) return { thread };
      if (row.seen_through <= thread.seenThrough) return { thread };
      await writeThreadRead(db, channelId, rootSequence, row.seen_through);
      const next = { ...thread, seenThrough: row.seen_through };
      return {
        thread: next,
        change: {
          channelId,
          events: [
            {
              type: "thread_read" as const,
              rootSequence,
              seenThrough: next.seenThrough,
              revision: await advanceRevision(db, channelId),
            },
          ],
        },
      };
    });
  }

  /** Appends a user or Agent message. The lead can flag its own message as a request for the user.
   *  An ID the Channel already has returns that stored message without recording an event. */
  async appendMessage({
    channelId,
    attachments,
    request,
    replies,
    threadRootSequence,
    alsoPostToChannel,
    ...message
  }: Omit<
    ChannelConversationMessage,
    "sequence" | "timestamp" | "reactions" | "request" | "attachments"
  > & {
    channelId: string;
    request?: boolean;
    attachments?: StoredAttachment[];
  }): Promise<
    ChannelChange & {
      message: ChannelConversationMessage;
      acknowledgedRequest: boolean;
    }
  > {
    // A lead's Agent ID is its Channel's ID.
    if (request && !(message.sender.type === "agent" && message.sender.agentId === channelId)) {
      throw new Error("Only the channel lead can request input.");
    }
    if (request && threadRootSequence !== undefined && !alsoPostToChannel) {
      throw new RefusalError("A request in a thread must also be posted to the Channel.");
    }
    return inStateTransaction(this.db, async (db) => {
      const channel = await requireChannel(db, channelId);
      // Message IDs are unique across Channels.
      const [row] = await db<ChannelMessageRow[]>`
        SELECT * FROM channel_messages WHERE id = ${message.id}
      `;
      // A retried post returns the stored message and commits nothing.
      if (row) {
        if (row.channel_id !== channelId) throw new RefusalError("Message ID already exists.");
        const stored = messageFromRow(row, []);
        if (isChannelSystemMessage(stored)) throw new RefusalError("Message ID already exists.");
        return {
          channelId,
          events: [],
          message: stored,
          acknowledgedRequest: false,
        };
      }
      if (alsoPostToChannel && threadRootSequence === undefined) {
        throw new RefusalError("Only a thread reply can also be sent to the channel.");
      }
      if (threadRootSequence !== undefined) {
        await requireThreadRoot(db, channelId, threadRootSequence);
      }
      const change = await appendMessage(db, channelId, (position) => ({
        ...message,
        ...position,
        ...(threadRootSequence !== undefined ? { threadRootSequence } : {}),
        ...(alsoPostToChannel ? { alsoPostToChannel: true as const } : {}),
        ...(request ? { request: true as const } : {}),
        ...(replies ? { replies } : {}),
        ...(attachments?.length ? { attachments } : {}),
      }));
      if (isChannelSystemMessage(change.message)) {
        throw new Error("A conversation post cannot append a system message.");
      }
      return {
        ...(await recordChannelChange(db, channel, [change])),
        message: change.message,
        acknowledgedRequest:
          change.type === "message" &&
          message.sender.type === "user" &&
          channel.requestSequence !== null,
      };
    });
  }

  async setMessageReaction(input: {
    channelId: string;
    sequence: number;
    agentId: string;
    reaction: ChannelReaction["reaction"] | null;
  }) {
    return inStateTransaction(this.db, async (db) => {
      if (input.reaction === null) {
        const rows = await db<{ agent_id: string }[]>`
          DELETE FROM channel_message_reactions
          WHERE channel_id = ${input.channelId}
            AND message_sequence = ${input.sequence}
            AND agent_id = ${input.agentId}
          RETURNING agent_id
        `;
        if (rows.length === 0) return null;
      } else {
        const [row] = await db<{ agent_id: string }[]>`
          INSERT INTO channel_message_reactions (
            channel_id, message_sequence, agent_id, reaction
          )
          SELECT ${input.channelId}, ${input.sequence}, ${input.agentId}, ${input.reaction}
          FROM channel_messages
          WHERE channel_id = ${input.channelId}
            AND sequence = ${input.sequence}
            AND sender_type <> 'system'
          ON CONFLICT(channel_id, message_sequence, agent_id)
          DO UPDATE SET reaction = excluded.reaction
          RETURNING agent_id
        `;
        if (!row) throw new Error("React to a user or Agent message in this Channel.");
      }
      return {
        channelId: input.channelId,
        events: [
          {
            type: "reaction" as const,
            sequence: input.sequence,
            agentId: input.agentId,
            reaction: input.reaction,
            revision: await advanceRevision(db, input.channelId),
          },
        ],
      };
    });
  }

  /** Bookmarks only the user's messages and agents' messages, and changes nothing else. */
  async bookmarkMessage({ channelId, sequence, bookmarked }: BookmarkChannelMessageInput) {
    return inStateTransaction(this.db, async (db) => {
      const [row] = await db<Pick<ChannelRow, "bookmarks">[]>`
        SELECT bookmarks FROM channels WHERE id = ${channelId}
      `;
      if (!row) throw new NotFoundError("Channel");
      const current = channelBookmarksSchema.parse(JSON.parse(row.bookmarks));
      if (current.includes(sequence) === bookmarked) return null;
      if (bookmarked) {
        const [message] = await db`
          SELECT 1 FROM channel_messages
          WHERE channel_id = ${channelId} AND sequence = ${sequence} AND sender_type <> 'system'
        `;
        if (!message) throw new RefusalError("Bookmark a user or agent message in this Channel.");
      }
      const bookmarks = bookmarked
        ? [...current, sequence].sort((left, right) => left - right)
        : current.filter((bookmark) => bookmark !== sequence);
      const [{ revision }] = await db<Pick<ChannelRow, "revision">[]>`
        UPDATE channels SET bookmarks = ${JSON.stringify(bookmarks)}, revision = revision + 1
        WHERE id = ${channelId}
        RETURNING revision
      `;
      return { channelId, events: [{ type: "bookmarks" as const, bookmarks, revision }] };
    });
  }

  async listArtifacts(channelId: string): Promise<ChannelArtifact[]> {
    return listArtifacts(this.db, channelId);
  }

  async shareArtifact(input: {
    channelId: string;
    file: ChannelArtifact["file"];
    title: string;
    actor: ChannelActor;
  }) {
    return inStateTransaction(this.db, async (db) => {
      const [row] = await db<ChannelArtifactRow[]>`
        INSERT INTO channel_artifacts (
          channel_id, kind, session_id, path, title, created_at
        ) VALUES (
          ${input.channelId}, ${input.file.kind},
          ${input.file.kind === "session" ? input.file.sessionId : null},
          ${input.file.path}, ${input.title}, ${new Date().toISOString()}
        )
        ON CONFLICT DO UPDATE SET title = excluded.title
        WHERE channel_artifacts.title <> excluded.title
        RETURNING kind, session_id, path, title, created_at
      `;
      if (!row)
        return {
          channelId: input.channelId,
          events: [],
          artifact: { file: input.file, title: input.title },
        };
      const channel = await requireChannel(db, input.channelId);
      const artifact = artifactFromRow(row);
      const change = await appendSystemMessage(db, input.channelId, {
        type: "artifact_shared",
        actor: input.actor,
        artifact: { file: artifact.file, title: artifact.title },
      });
      return { ...(await recordChannelChange(db, channel, [change])), artifact };
    });
  }

  /** Unshares an artifact, or returns null when it's already gone. The message's reducer unlinks
   *  task references to it, and the file stays on disk. */
  async removeArtifact(channelId: string, artifactId: string, actor: ChannelActor) {
    return inStateTransaction(this.db, async (db) => {
      const artifact = (await listArtifacts(db, channelId)).find(({ id }) => id === artifactId);
      if (!artifact) return null;
      const channel = await requireChannel(db, channelId);
      const { file } = artifact;
      await db`
        DELETE FROM channel_artifacts
        WHERE channel_id = ${channelId} AND kind = ${file.kind} AND path = ${file.path}
          AND session_id IS ${file.kind === "session" ? file.sessionId : null}
      `;
      const change = await appendSystemMessage(db, channelId, {
        type: "artifact_removed",
        actor,
        artifact: { file, title: artifact.title },
      });
      return recordChannelChange(db, channel, [change]);
    });
  }

  async listRoutines(channelId: string): Promise<ChannelRoutine[]> {
    return listRoutines(this.db, channelId);
  }

  /** Adds a routine to the Channel, or changes one. An identical change is a no-op. */
  async setRoutine(channelId: string, { routineId, ...input }: SetChannelRoutineInput) {
    return inStateTransaction(this.db, async (db) => {
      const channel = await requireChannel(db, channelId);
      const routine = { id: routineId ?? crypto.randomUUID(), ...input };
      const nextAt = nextCronOccurrence(input.schedule, new Date()).toISOString();
      if (routineId) {
        const [current] = await db<ChannelRoutine[]>`
          SELECT id, title, schedule, prompt FROM channel_routines
          WHERE id = ${routineId} AND channel_id = ${channel.id}
        `;
        if (!current) throw new Error("Routine not found in this channel.");
        if (Bun.deepEquals(current, routine)) {
          return { channelId: channel.id, events: [], routine };
        }
        await db`
          UPDATE channel_routines SET ${db({ ...input, next_at: nextAt })} WHERE id = ${routineId}
        `;
      } else {
        await db`
          INSERT INTO channel_routines ${db({
            ...routine,
            channel_id: channel.id,
            next_at: nextAt,
            created_at: new Date().toISOString(),
          })}
        `;
      }
      const change = await appendSystemMessage(db, channel.id, {
        type: routineId ? "routine_edited" : "routine_scheduled",
        routine,
      });
      return { ...(await recordChannelChange(db, channel, [change])), routine };
    });
  }

  /** Deletes a routine, or returns null when it's already gone. */
  async deleteRoutine(channelId: string, routineId: string) {
    return inStateTransaction(this.db, async (db) => {
      const [row] = await db<ChannelRoutine[]>`
        DELETE FROM channel_routines WHERE id = ${routineId} AND channel_id = ${channelId}
        RETURNING id, title, schedule, prompt
      `;
      if (!row) return null;
      const channel = await requireChannel(db, channelId);
      const change = await appendSystemMessage(db, channelId, {
        type: "routine_deleted",
        routine: row,
      });
      return recordChannelChange(db, channel, [change]);
    });
  }

  /**
   * Claims every due follow-up and routine, so each wakes its agent once. A follow-up clears its
   * waiting status. A routine moves past `now`, so runs missed while stopped collapse into one.
   */
  async claimDueWakes(now: Date) {
    return inStateTransaction(this.db, async (db) => {
      const workers = new WorkerDatabase(db);
      const followUps = [];
      for (const worker of await workers.list("channel")) {
        const metadata = channelAgentMetadataSchema.parse(worker.metadata);
        const { status } = metadata;
        if (status?.state !== "waiting" || !status.wakeAt || new Date(status.wakeAt) > now)
          continue;
        await workers.update(worker.sessionId, {
          metadata: applyPatch(metadata, { status: null }),
        });
        const revision = await advanceRevision(db, worker.channelId);
        followUps.push({
          agentId: worker.sessionId,
          change: {
            channelId: worker.channelId,
            events: [{ type: "status" as const, agentId: worker.sessionId, revision }],
          },
          waitingFor: status.text,
        });
      }
      const routines = await db<(ChannelRoutine & { channel_id: string })[]>`
        SELECT id, channel_id, title, schedule, prompt FROM channel_routines
        WHERE next_at <= ${now.toISOString()}
      `;
      for (const { id, schedule } of routines) {
        await db`
          UPDATE channel_routines
          SET next_at = ${nextCronOccurrence(schedule, now).toISOString()}
          WHERE id = ${id}
        `;
      }
      const checkIns: {
        agentId: string;
        taskId: string;
        title: string;
        checkInAt: string;
      }[] = [];
      const taskChanges: ChannelChange[] = [];
      for (const row of await readChannelRows(db)) {
        const channel = channelFromRow(row);
        const claim = (tasks: readonly ChannelTask[]): ChannelTask[] =>
          tasks.map((task) => {
            const next = task.children ? { ...task, children: claim(task.children) } : task;
            if (
              task.status !== "in_progress" ||
              !task.owner ||
              !task.checkInAt ||
              Date.parse(task.checkInAt) > now.getTime()
            )
              return next;
            if (task.owner.type === "agent")
              checkIns.push({
                agentId: task.owner.agentId,
                taskId: task.id,
                title: task.title,
                checkInAt: task.checkInAt,
              });
            return applyPatch(next, { checkInAt: null });
          });
        const tasks = claim(channel.tasks);
        if (Bun.deepEquals(tasks, channel.tasks)) continue;
        taskChanges.push(
          await recordChannelChange(db, channel, [
            {
              type: "tasks",
              revision: await advanceRevision(db, channel.id),
              tasks,
            },
          ]),
        );
      }
      return {
        followUps,
        checkIns,
        taskChanges,
        routines: routines.map(({ channel_id, title, prompt }) => ({
          channelId: channel_id,
          title,
          prompt,
        })),
      };
    });
  }
}

async function readRevision(db: Bun.SQL, channelId: string) {
  const [channel] = await db<Pick<ChannelRow, "revision">[]>`
    SELECT revision FROM channels WHERE id = ${channelId}
  `;
  return channel?.revision;
}

async function advanceRevision(db: Bun.SQL, channelId: string): Promise<number> {
  const [channel] = await db<Pick<ChannelRow, "revision">[]>`
    UPDATE channels SET revision = revision + 1 WHERE id = ${channelId} RETURNING revision
  `;
  if (!channel) throw new NotFoundError("Channel");
  return channel.revision;
}

/** Fold this transaction's events into metadata and persist what they derive: attention cursors
 *  and tasks, which only change through events. */
async function recordChannelChange<Event extends ChannelEvent>(
  db: Bun.SQL,
  previous: Channel,
  events: Event[],
) {
  const { tasks, ...channel } = events.reduce(reduceChannel, previous);
  if (
    channel.seenThrough !== previous.seenThrough ||
    channel.completedSequence !== previous.completedSequence ||
    !Bun.deepEquals(tasks, previous.tasks)
  ) {
    await db`
      UPDATE channels
      SET seen_through = ${channel.seenThrough},
        completed_sequence = ${channel.completedSequence},
        tasks = ${JSON.stringify(tasks)}
      WHERE id = ${channel.id}
    `;
  }
  const [row] = await db<Pick<ChannelRow, "revision" | "group_name">[]>`
    SELECT revision, group_name FROM channels WHERE id = ${channel.id}
  `;
  if (!row) throw new NotFoundError("Channel");
  return { channelId: channel.id, events, channel: await readCatalogEntry(db, channel, row) };
}

async function updateChannelFields(
  db: Bun.SQL,
  current: Channel,
  changes: ChannelChanges,
  actor: ChannelActor,
) {
  if (changes.model && changes.model.provider !== current.model.provider) {
    throw new RefusalError("The lead's provider cannot change without losing its session history.");
  }
  // A stored image is a name in the Channel's folder, which clients reach by its URL.
  const next = applyPatch(current, {
    ...changes,
    avatar: changes.avatar && channelAvatar(current.id, changes.avatar),
  });
  const events: ChannelEvent[] = [];
  if (Bun.deepEquals(next, current)) {
    return { ...(await recordChannelChange(db, current, events)), purposeChanged: false };
  }
  const updates: ChannelSystemMessageContent[] = [];
  if (next.name !== current.name) updates.push({ type: "channel_renamed", actor, name: next.name });
  if (next.purpose !== current.purpose)
    updates.push({ type: "channel_purpose_changed", actor, purpose: next.purpose ?? null });
  if (next.directory !== current.directory)
    updates.push({ type: "channel_directory_changed", actor, directory: next.directory ?? null });
  // Like the Channel's row, the message records the stored name, and reading it serves the URL.
  if (changes.avatar && !Bun.deepEquals(next.avatar, current.avatar))
    updates.push({ type: "channel_avatar_changed", actor, avatar: changes.avatar });
  if (!Bun.deepEquals(next.preview, current.preview))
    updates.push({ type: "preview_changed", actor, preview: next.preview ?? null });
  // User edits count as activity.
  const updatedAt = actor.type === "user" ? new Date().toISOString() : current.updatedAt;
  await db`
    UPDATE channels SET ${db({
      ...channelColumns(next),
      ...(changes.avatar ? { avatar: JSON.stringify(changes.avatar) } : {}),
      updated_at: updatedAt,
    })}
    WHERE id = ${current.id}
  `;
  if (!Bun.deepEquals(next.model, current.model)) {
    events.push({
      type: "model",
      revision: await advanceRevision(db, current.id),
      model: next.model,
      updatedAt,
    });
  }
  for (const content of updates) {
    events.push(await appendSystemMessage(db, current.id, content));
  }
  return {
    ...(await recordChannelChange(db, current, events)),
    purposeChanged: next.purpose !== current.purpose,
  };
}

function channelColumns(
  channel: Pick<Channel, "name" | "purpose" | "directory" | "model" | "preview">,
) {
  return {
    name: channel.name,
    purpose: channel.purpose ?? null,
    directory: channel.directory ?? null,
    model: JSON.stringify(channel.model),
    preview: channel.preview ? JSON.stringify(channel.preview) : null,
  };
}

function appendSystemMessage(db: Bun.SQL, channelId: string, content: ChannelSystemMessageContent) {
  return appendMessage(db, channelId, (position) => ({
    ...position,
    id: crypto.randomUUID(),
    sender: { type: "system" },
    content,
  }));
}

async function appendMessage(
  db: Bun.SQL,
  channelId: string,
  build: (position: Pick<ChannelMessage, "sequence" | "timestamp">) => AppendableChannelMessage,
) {
  const now = new Date().toISOString();
  const [channel] = await db<Pick<ChannelRow, "latest_sequence" | "revision">[]>`
    UPDATE channels
    SET
      latest_sequence = latest_sequence + 1,
      revision = revision + 1,
      updated_at = ${now}
    WHERE id = ${channelId}
    RETURNING latest_sequence, revision
  `;
  if (!channel) throw new NotFoundError("Channel");
  const message = build({
    sequence: channel.latest_sequence,
    timestamp: now,
  });
  const row = {
    channel_id: channelId,
    id: message.id,
    sequence: message.sequence,
    timestamp: message.timestamp,
    sender_type: message.sender.type,
    sender_agent_id: message.sender.type === "agent" ? message.sender.agentId : null,
    content:
      typeof message.content === "string" ? message.content : JSON.stringify(message.content),
    attachments: message.attachments?.length ? JSON.stringify(message.attachments) : null,
    request: message.request ? 1 : 0,
    replies: message.replies ? JSON.stringify(message.replies) : null,
    thread_root_sequence:
      message.sender.type !== "system" ? (message.threadRootSequence ?? null) : null,
    also_post_to_channel: message.sender.type !== "system" && message.alsoPostToChannel ? 1 : 0,
  };
  await db`INSERT INTO channel_messages ${db(row)}`;
  const stored = messageFromRow(row, []);
  if (!isChannelSystemMessage(stored) && stored.threadRootSequence !== undefined) {
    if (stored.sender.type === "user") {
      await writeThreadRead(db, channelId, stored.threadRootSequence, stored.sequence);
    }
    const [thread] = await listThreads(db, channelId, stored.threadRootSequence);
    if (!thread) throw new Error("Stored thread reply has no thread summary.");
    if (!stored.alsoPostToChannel) {
      return {
        type: "thread_message" as const,
        message: stored,
        thread,
        revision: channel.revision,
      };
    }
    return {
      type: "message" as const,
      message: stored,
      thread,
      revision: channel.revision,
    };
  }
  return {
    type: "message" as const,
    message: stored,
    revision: channel.revision,
  };
}

type AppendableChannelMessage =
  | (Omit<ChannelConversationMessage, "attachments"> & { attachments?: StoredAttachment[] })
  | (Omit<ChannelSystemMessage, "attachments"> & {
      attachments?: never;
      request?: never;
      replies?: never;
      threadRootSequence?: never;
      alsoPostToChannel?: never;
    });

async function changeAgentStatus(
  db: Bun.SQL,
  agentId: string,
  status: ChannelAgentStatus | undefined,
  required: boolean,
  requiredStates?: readonly ChannelAgentStatus["state"][],
) {
  return inStateTransaction(db, async (transaction) => {
    const worker = await new WorkerDatabase(transaction).get(agentId, "channel");
    if (!worker) {
      if (required) throw new Error("Channel agent not found.");
      return null;
    }
    const metadata = channelAgentMetadataSchema.parse(worker.metadata);
    if (requiredStates && !(metadata.status && requiredStates.includes(metadata.status.state)))
      return null;
    const { wakeCommand } = metadata;
    const next = status?.state === "waiting" && wakeCommand ? { ...status, wakeCommand } : status;
    if (Bun.deepEquals(metadata.status, next)) return null;
    await new WorkerDatabase(transaction).update(worker.sessionId, {
      metadata: applyPatch(metadata, { status: next ?? null }),
    });
    return {
      channelId: worker.channelId,
      events: [
        {
          type: "status" as const,
          agentId,
          status: next,
          revision: await advanceRevision(transaction, worker.channelId),
        },
      ],
    };
  });
}

async function getAgent(db: Bun.SQL, agentId: string) {
  const worker = await new WorkerDatabase(db).get(agentId, "channel");
  if (!worker) return null;
  return channelAgentFromWorker(worker);
}

async function readCatalogEntry(
  db: Bun.SQL,
  channel: Omit<Channel, "tasks">,
  { revision, group_name }: Pick<ChannelRow, "revision" | "group_name">,
): Promise<ChannelCatalogEntry> {
  return { ...channel, revision, inbox: await readInbox(db, channel), group: group_name };
}

/** The lead's open requests and the newest unread messages for the user, oldest first and without
 *  reactions, as the catalog shows them. */
async function readInbox(
  db: Bun.SQL,
  {
    id,
    seenThrough,
    latestSequence,
    requestSequence,
  }: Pick<Channel, "id" | "seenThrough" | "latestSequence" | "requestSequence">,
): Promise<ChannelConversationMessage[]> {
  // The cursors already say when nothing is open or unread, which is most commits.
  const [requests, unread] = await Promise.all([
    requestSequence === null ? [] : readOpenRequestRows(db, id),
    latestSequence === seenThrough
      ? []
      : // The lead's messages and any that name @user; `isForUser` decides, and since handoffs are
        // among them, the read reaches past them to fill the limit.
        db<ChannelMessageRow[]>`
          SELECT * FROM channel_messages
          WHERE channel_id = ${id} AND sender_type = 'agent' AND request = 0
            AND sequence > ${seenThrough}
            AND (sender_agent_id = ${id} OR content LIKE '%@user%')
            AND ${transcriptMessage(db)}
          ORDER BY sequence DESC
          LIMIT ${INBOX_SCAN_LIMIT}
        `,
  ]);
  const forUser = unread
    .map((row) => messageFromRow(row, []) as ChannelConversationMessage)
    .filter((message) => isForUser(message, { id }))
    .slice(0, CHANNEL_INBOX_LIMIT);
  return [
    ...requests.map((row) => messageFromRow(row, []) as ChannelConversationMessage),
    ...forUser,
  ].sort((left, right) => left.sequence - right.sequence);
}

/** The lead's requests since the user's latest post, oldest first. */
function readOpenRequestRows(db: Bun.SQL, channelId: string) {
  // CROSS JOIN keeps channels outermost, so each finds its requests by index rather than a scan.
  return db<ChannelMessageRow[]>`
    SELECT channel_messages.* FROM channels
    CROSS JOIN channel_messages ON channel_messages.channel_id = channels.id
      AND channel_messages.request = 1 AND channel_messages.sequence > ${userPostedThrough(db)}
    WHERE channels.id = ${channelId}
    ORDER BY channel_messages.sequence
  `;
}

async function listMessagesBefore(
  db: Bun.SQL,
  channelId: string,
  beforeSequence?: number,
  limit = 100,
  scope: "all" | "transcript" = "all",
): Promise<ChannelMessage[]> {
  const before = beforeSequence ?? Number.MAX_SAFE_INTEGER;
  const transcript = scope === "transcript" ? db`AND ${transcriptMessage(db)}` : db``;
  const rows = await db<ChannelMessageRow[]>`
    SELECT * FROM channel_messages
    WHERE channel_id = ${channelId} AND sequence < ${before} ${transcript}
    ORDER BY sequence DESC
    LIMIT ${limit}
  `;
  return hydrateMessages(db, channelId, rows.reverse());
}

async function hydrateMessages(
  db: Bun.SQL,
  channelId: string,
  rows: ChannelMessageRow[],
): Promise<ChannelMessage[]> {
  const firstSequence = rows[0]?.sequence;
  const lastSequence = rows.at(-1)?.sequence;
  if (firstSequence === undefined || lastSequence === undefined) return [];
  const reactionRows = await db<ChannelReactionRow[]>`
    SELECT message_sequence, agent_id, reaction FROM channel_message_reactions
    WHERE channel_id = ${channelId}
      AND message_sequence >= ${firstSequence}
      AND message_sequence <= ${lastSequence}
    ORDER BY message_sequence, agent_id
  `;
  const reactions = reactionsByMessage(reactionRows);
  return rows.map((row) => messageFromRow(row, reactions.get(row.sequence) ?? []));
}

async function listArtifacts(db: Bun.SQL, channelId: string): Promise<ChannelArtifact[]> {
  const rows = await db<ChannelArtifactRow[]>`
    SELECT kind, session_id, path, title, created_at FROM channel_artifacts
    WHERE channel_id = ${channelId}
    ORDER BY created_at, kind, session_id, path
  `;
  return rows.map(artifactFromRow);
}

async function listRoutines(db: Bun.SQL, channelId: string): Promise<ChannelRoutine[]> {
  return db<ChannelRoutine[]>`
    SELECT id, title, schedule, prompt FROM channel_routines
    WHERE channel_id = ${channelId}
    ORDER BY created_at, id
  `;
}

/** Threads with replies, including roots outside the main transcript's loaded window. */
async function listThreads(
  db: Bun.SQL,
  channelId: string,
  rootSequence?: number,
): Promise<ChannelThread[]> {
  const root =
    rootSequence === undefined ? db`` : db`AND replies.thread_root_sequence = ${rootSequence}`;
  const rows = await db<
    { root: number; reply_count: number; latest: number; seen_through: number | null }[]
  >`
    SELECT replies.thread_root_sequence AS root, COUNT(*) AS reply_count,
      MAX(replies.sequence) AS latest, reads.seen_through
    FROM channel_messages AS replies
    LEFT JOIN channel_thread_reads AS reads
      ON reads.channel_id = replies.channel_id
      AND reads.root_sequence = replies.thread_root_sequence
    WHERE replies.channel_id = ${channelId}
      AND replies.thread_root_sequence IS NOT NULL ${root}
    GROUP BY replies.thread_root_sequence
    ORDER BY replies.thread_root_sequence
  `;
  return rows.map((row) => ({
    rootSequence: row.root,
    replyCount: row.reply_count,
    latestSequence: row.latest,
    seenThrough: row.seen_through ?? row.root,
  }));
}

/** A thread's root is a top-level user or agent message in this Channel. */
async function readThreadRoot(
  db: Bun.SQL,
  channelId: string,
  sequence: number,
): Promise<ChannelConversationMessage | null> {
  const rows = await db<ChannelMessageRow[]>`
    SELECT * FROM channel_messages
    WHERE channel_id = ${channelId} AND sequence = ${sequence}
      AND sender_type <> 'system' AND thread_root_sequence IS NULL
  `;
  const [root] = await hydrateMessages(db, channelId, rows);
  return root && !isChannelSystemMessage(root) ? root : null;
}

async function requireThreadRoot(db: Bun.SQL, channelId: string, sequence: number) {
  const root = await readThreadRoot(db, channelId, sequence);
  if (!root) {
    throw new RefusalError("Reply to a top-level user or agent message in this channel.");
  }
  return root;
}

function emptyThread(rootSequence: number): ChannelThread {
  return {
    rootSequence,
    replyCount: 0,
    latestSequence: rootSequence,
    seenThrough: rootSequence,
  };
}

async function writeThreadRead(
  db: Bun.SQL,
  channelId: string,
  rootSequence: number,
  seenThrough: number,
): Promise<void> {
  await db`
    INSERT INTO channel_thread_reads ${db({
      channel_id: channelId,
      root_sequence: rootSequence,
      seen_through: seenThrough,
    })}
    ON CONFLICT(channel_id, root_sequence) DO UPDATE
      SET seen_through = MAX(seen_through, excluded.seen_through)
  `;
}

type ChannelRow = {
  id: string;
  name: string;
  avatar: string | null;
  purpose: string | null;
  directory: string | null;
  model: string;
  tasks: string;
  preview: string | null;
  latest_sequence: number;
  revision: number;
  seen_through: number;
  request_sequence: number | null;
  completed_sequence: number | null;
  updated_at: string;
  bookmarks: string;
  group_name: EntityGroup;
};

type ChannelMessageRow = {
  id: string;
  channel_id: string;
  sequence: number;
  sender_type: ChannelMessageSender["type"];
  sender_agent_id: string | null;
  content: string;
  request: number;
  attachments: string | null;
  replies: string | null;
  thread_root_sequence: number | null;
  also_post_to_channel: number;
  timestamp: string;
};

type ChannelReactionRow = {
  message_sequence: number;
  agent_id: string;
  reaction: ChannelReaction["reaction"];
};

type ChannelArtifactRow = { path: string; title: string; created_at: string } & (
  | { kind: "session"; session_id: string }
  | { kind: "machine"; session_id: null }
);

async function readChannelRows(db: Bun.SQL, channelId?: string) {
  const where = channelId === undefined ? db`` : db`WHERE id = ${channelId}`;
  return db<ChannelRow[]>`
    SELECT *, ${openRequestSequence(db)} AS request_sequence FROM channels
    ${where}
    ORDER BY updated_at DESC, id
  `;
}

/** The lead's newest request since the user's latest post, which a post acknowledges. */
function openRequestSequence(db: Bun.SQL) {
  return db`(
    SELECT MAX(sequence) FROM channel_messages
    WHERE channel_id = channels.id AND request = 1 AND sequence > ${userPostedThrough(db)}
  )`;
}

/** The user's latest transcript post in the Channel, which answers every request before it. */
function userPostedThrough(db: Bun.SQL) {
  return db`COALESCE((
    SELECT MAX(sequence) FROM channel_messages
    WHERE channel_id = channels.id AND sender_type = 'user'
      AND ${transcriptMessage(db)}
  ), 0)`;
}

function transcriptMessage(db: Bun.SQL) {
  return db`(thread_root_sequence IS NULL OR also_post_to_channel = 1)`;
}

function channelFromRow(row: ChannelRow): Channel {
  return {
    ...channelMetadataFromRow(row),
    tasks: channelTaskSchema.array().parse(JSON.parse(row.tasks)),
  };
}

/** Everything but tasks, which the catalog leaves to each Channel's detail. */
function channelMetadataFromRow(row: ChannelRow): Omit<Channel, "tasks"> {
  return {
    id: row.id,
    name: row.name,
    ...(row.avatar
      ? { avatar: channelAvatar(row.id, channelAvatarSchema.parse(JSON.parse(row.avatar))) }
      : {}),
    ...(row.purpose ? { purpose: row.purpose } : {}),
    ...(row.directory ? { directory: row.directory } : {}),
    model: modelConfigurationSchema.parse(JSON.parse(row.model)),
    ...(row.preview ? { preview: previewSchema.parse(JSON.parse(row.preview)) } : {}),
    latestSequence: row.latest_sequence,
    seenThrough: row.seen_through,
    completedSequence: row.completed_sequence,
    requestSequence: row.request_sequence,
    updatedAt: row.updated_at,
  };
}

async function requireChannelWorker(
  db: Bun.SQL,
  sessionId: string,
): Promise<Extract<Worker, { type: "channel" }>> {
  const worker = await new WorkerDatabase(db).get(sessionId, "channel");
  if (!worker) throw new Error("Channel agent not found.");
  return worker;
}

async function requireChannelMemberWorker(
  db: Bun.SQL,
  sessionId: string,
): Promise<Extract<Worker, { type: "channel" }>> {
  const worker = await requireChannelWorker(db, sessionId);
  if (isChannelLead(worker)) throw new Error("Channel member not found.");
  return worker;
}

async function requireChannel(db: Bun.SQL, channelId: string): Promise<Channel> {
  const [row] = await readChannelRows(db, channelId);
  if (!row) throw new NotFoundError("Channel");
  return channelFromRow(row);
}

async function assertMemberNameAvailable(
  db: Bun.SQL,
  channelId: string,
  name: string | undefined,
  exceptSessionId?: string,
): Promise<void> {
  if (!name) throw new Error("Channel members require a name.");
  const handle = agentHandleFromName(name);
  if (handle === agentHandleFromName(CHANNEL_LEAD_PROFILE.name)) {
    throw new RefusalError(`The intrinsic lead already uses the @${handle} mention.`);
  }
  if (handle === "user" || handle === "everyone") {
    throw new RefusalError(`The @${handle} mention is reserved.`);
  }
  const workers = await new WorkerDatabase(db).list({ type: "channel", channelId });
  const conflict = workers.find(
    (worker) =>
      !isChannelLead(worker) &&
      worker.sessionId !== exceptSessionId &&
      worker.name &&
      agentHandleFromName(worker.name) === handle,
  );
  if (conflict) throw new RefusalError(`${conflict.name} already uses the @${handle} mention.`);
}

function artifactFromRow(row: ChannelArtifactRow): ChannelArtifact {
  const file =
    row.kind === "session" ? sessionFile(row.session_id, row.path) : machineFile(row.path);
  return {
    id: workspaceFileId(file),
    file,
    title: row.title,
    sharedAt: row.created_at,
    url: createFileServeUrl(file),
  };
}

function messageFromRow(row: ChannelMessageRow, reactions: ChannelReaction[]): ChannelMessage {
  const common = {
    id: row.id,
    sequence: row.sequence,
    timestamp: row.timestamp,
  };
  if (row.sender_type === "system") {
    const content = channelSystemMessageContentSchema.parse(JSON.parse(row.content));
    if (content.type === "channel_avatar_changed") {
      const avatar = channelAvatar(row.channel_id, content.avatar);
      return { ...common, sender: { type: "system" }, content: { ...content, avatar } };
    }
    if (!("artifact" in content)) return { ...common, sender: { type: "system" }, content };
    const { file } = content.artifact;
    const address = { id: workspaceFileId(file), url: createFileServeUrl(file) };
    return {
      ...common,
      sender: { type: "system" },
      content: { ...content, artifact: { ...content.artifact, ...address } },
    };
  }

  const attachments = row.attachments
    ? channelAttachmentsSchema
        .parse(JSON.parse(row.attachments))
        .map((attachment) => channelAttachment(row.channel_id, row.id, attachment))
    : undefined;
  const replies = row.replies ? channelRepliesSchema.parse(JSON.parse(row.replies)) : undefined;
  return {
    ...common,
    sender: authoredSender(row.sender_agent_id),
    content: row.content,
    ...(row.thread_root_sequence !== null ? { threadRootSequence: row.thread_root_sequence } : {}),
    ...(row.also_post_to_channel ? { alsoPostToChannel: true as const } : {}),
    ...(row.request ? { request: true as const } : {}),
    ...(replies ? { replies } : {}),
    ...(attachments?.length ? { attachments } : {}),
    ...(reactions.length ? { reactions } : {}),
  };
}

/** A message's opening, as many words as a search match's excerpt holds. */
function openingExcerpt(content: string) {
  const words = content.trim().split(/\s+/);
  const opening = words.slice(0, EXCERPT_WORDS).join(" ");
  return words.length > EXCERPT_WORDS ? `${opening}…` : opening;
}

/** Who wrote a user or agent message. Only an agent's message carries an agent ID. */
function authoredSender(agentId: string | null): Exclude<ChannelMessageSender, { type: "system" }> {
  return agentId === null ? { type: "user" } : { type: "agent", agentId };
}

function reactionsByMessage(rows: ChannelReactionRow[]): Map<number, ChannelReaction[]> {
  const reactions = new Map<number, ChannelReaction[]>();
  for (const row of rows) {
    const messageReactions = reactions.get(row.message_sequence) ?? [];
    messageReactions.push({ agentId: row.agent_id, reaction: row.reaction });
    reactions.set(row.message_sequence, messageReactions);
  }
  return reactions;
}

/** Owners are written as @user or an agent's ID or mention, and stored as actors. */
async function resolveTaskReferences(
  db: Bun.SQL,
  channelId: string,
  tasks: readonly ChannelTaskInput[],
): Promise<ChannelTask[]> {
  const [workers, artifacts] = await Promise.all([
    new WorkerDatabase(db).list({ type: "channel", channelId }),
    listArtifacts(db, channelId),
  ]);
  const agents = workers.map(channelAgentFromWorker);
  const artifactIds = new Set(artifacts.map(({ id }) => id));
  const resolve = (tasks: readonly ChannelTaskInput[]): ChannelTask[] =>
    tasks.map(({ owner, children, ...task }) => {
      const agentId =
        owner && !USER_OWNER.test(owner) ? resolveChannelAgentId(agents, owner) : null;
      if (agentId === undefined) {
        throw new Error("Task owners must be the user, the channel lead, or a current member.");
      }
      if (task.artifactId && !artifactIds.has(task.artifactId)) {
        throw new Error(`Task "${task.id}" must reference an artifact shared in this channel.`);
      }
      return {
        ...task,
        ...(owner && { owner: agentId ? { type: "agent", agentId } : { type: "user" } }),
        ...(children && { children: resolve(children) }),
      };
    });
  return resolve(tasks);
}

const USER_OWNER = /^@?user$/i;
