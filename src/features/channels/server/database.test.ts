import { channelAgent, createStoredChannel } from "@channels/server/testFixtures";
import { describe, expect, onTestFinished, setSystemTime, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  CHANNEL_INBOX_LIMIT,
  type ChannelConversationMessage,
  type ChannelMessage,
  type EditChannelTasksInput,
} from "@channels/model";
import { machineFile, sessionFile, workspaceFileId } from "@files/model";
import { createFileServeUrl } from "@files/model/paths";
import { createTestDatabase, migrate } from "@/server/database";
import { RefusalError } from "@/shared/server/http";
import { ChannelDatabase } from "./database";
import schema from "./schema";

const CHANNEL_DEFAULTS = {
  purpose: "Coordinate the work to a useful result.",
  model: { provider: "copilot", name: "gpt-5.5" },
} as const;

const agent = (agentId: string) => ({ type: "agent", agentId }) as const;

async function openChannels() {
  const database = await createTestDatabase();
  onTestFinished(() => database.close());
  return new ChannelDatabase(database);
}

/** The Channel as the catalog lists it, which each commit returns. */
async function catalogOf(channels: ChannelDatabase, channelId: string) {
  return (await channels.listChannels()).channels.find(({ id }) => id === channelId);
}

test("upgrading from the earlier fork preserves replies, cross-posts, and read positions", async () => {
  const database = new Bun.SQL({ adapter: "sqlite", filename: ":memory:", strict: true });
  onTestFinished(() => database.close());
  await database`PRAGMA foreign_keys = ON`;
  await migrate(database, { channels: schema.slice(0, -1) });
  await database.unsafe(`
    ALTER TABLE channel_messages ADD COLUMN thread_root_sequence INTEGER;
    ALTER TABLE channel_messages ADD COLUMN goal_root INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE channel_messages ADD COLUMN also_post_to_channel INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX idx_channel_messages_thread
      ON channel_messages(channel_id, thread_root_sequence, sequence)
      WHERE thread_root_sequence IS NOT NULL;
    CREATE TABLE channel_thread_reads (
      channel_id TEXT NOT NULL,
      root_sequence INTEGER NOT NULL,
      seen_through INTEGER NOT NULL,
      PRIMARY KEY(channel_id, root_sequence),
      FOREIGN KEY(channel_id, root_sequence)
        REFERENCES channel_messages(channel_id, sequence) ON DELETE CASCADE
    );
    INSERT INTO channels (id, name, model, updated_at, latest_sequence)
      VALUES ('channel', 'Legacy', '{}', '2026-01-01', 5);
    INSERT INTO channel_messages
      (id, channel_id, sequence, sender_type, content, timestamp, thread_root_sequence,
        also_post_to_channel)
      VALUES ('root', 'channel', 1, 'user', 'Root', '2026-01-01', NULL, 0),
        ('hidden', 'channel', 2, 'user', 'Private reply', '2026-01-01', 1, 0),
        ('shared', 'channel', 3, 'user', 'Cross-post', '2026-01-01', 1, 1),
        ('root2', 'channel', 4, 'user', 'Other root', '2026-01-01', NULL, 0),
        ('reply2', 'channel', 5, 'user', 'Other reply', '2026-01-01', 4, 0);
    INSERT INTO channel_thread_reads VALUES ('channel', 1, 2), ('channel', 4, 1);
  `);

  await migrate(database, { channels: schema });
  const channels = new ChannelDatabase(database);
  expect(await channels.getThread("channel", 1)).toMatchObject({
    replies: [{ id: "hidden" }, { id: "shared", alsoPostToChannel: true }],
    thread: { seenThrough: 2, latestSequence: 3 },
  });
  expect((await channels.getHistory("channel", 6))?.messages.map(({ id }) => id)).toEqual([
    "root",
    "shared",
    "root2",
  ]);
  expect((await channels.getThread("channel", 4))?.thread.seenThrough).toBe(4);
});

describe("channel attention", () => {
  async function setup() {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Attention", ...CHANNEL_DEFAULTS });
    const post = (
      content: string,
      sender: { type: "user" } | { type: "agent"; agentId: string } = {
        type: "agent",
        agentId: channel.id,
      },
    ) =>
      channels.appendMessage({
        id: crypto.randomUUID(),
        channelId: channel.id,
        sender,
        content,
      });
    /** Completes the list with one done task, returning the completion message. */
    const complete = async () => {
      const { events } = await channels.editTasks(channel.id, {
        operations: [{ type: "add", task: { id: "release", title: "Release", status: "done" } }],
      });
      return events.find((event) => event.type === "message")!.message;
    };
    /** Sends a lead message flagged as a user request, returning the question. */
    const ask = async (content: string, replies?: string[]) => {
      const { message } = await channels.appendMessage({
        id: crypto.randomUUID(),
        channelId: channel.id,
        sender: { type: "agent", agentId: channel.id },
        content,
        request: true,
        replies,
      });
      return message as ChannelConversationMessage;
    };
    return { channels, channel, post, complete, ask };
  }

  test("editing a complete list never repeats completion; reopening a task does", async () => {
    const { channels, channel } = await setup();
    const edit = async (operations: EditChannelTasksInput["operations"]) =>
      (await channels.editTasks(channel.id, { operations })).events.filter(
        (event) => event.type === "message",
      ).length;
    const add = (id: string, status: "pending" | "done") =>
      ({ type: "add", task: { id, title: id, status } }) as const;
    expect(await edit([add("release", "done")])).toBe(1);
    expect((await channels.getChannel(channel.id))?.completedSequence).toBe(1);
    expect(await edit([add("notes", "done")])).toBe(0);
    expect(await edit([add("ship", "pending")])).toBe(0);
    expect(await edit([{ type: "update", taskId: "ship", patch: { status: "done" } }])).toBe(1);
    expect(
      await edit(["release", "notes", "ship"].map((taskId) => ({ type: "remove", taskId }))),
    ).toBe(0);
  });

  test("a request persists on the lead message without an extra transcript entry", async () => {
    const { channels, channel, ask } = await setup();
    const question = await ask("Choose a name.", ["Ada", "Grace"]);
    expect(question).toMatchObject({
      sequence: 1,
      content: "Choose a name.",
      request: true,
      replies: ["Ada", "Grace"],
    });
    expect(await channels.listMessagesAfter(channel.id)).toEqual([question]);
    expect((await channels.getChannel(channel.id))?.requestSequence).toBe(1);
  });

  test("suggested replies persist only on a request", async () => {
    const { channels, channel } = await setup();
    await expect(
      channels.appendMessage({
        id: crypto.randomUUID(),
        channelId: channel.id,
        sender: { type: "agent", agentId: channel.id },
        content: "Ship it?",
        replies: ["Yes", "Not yet"],
      }),
    ).rejects.toThrow("CHECK constraint failed");
  });

  test("catalog attention includes messages outside the loaded window", async () => {
    const { channels, channel, post, complete, ask } = await setup();
    await complete();
    await ask("What should we do next?");
    for (let index = 0; index < 105; index++) await post(`Update ${index}`);
    const snapshot = await channels.getSnapshot(channel.id, 100);
    expect(snapshot?.messages).toHaveLength(100);
    expect((await channels.listChannels()).channels[0]).toMatchObject({
      completedSequence: 1,
      requestSequence: 2,
    });
    await ask("Which follow-up should we prioritize?");
    const entry = await catalogOf(channels, channel.id);
    expect(entry?.inbox.filter(({ request }) => request)).toMatchObject([
      { content: "What should we do next?" },
      { content: "Which follow-up should we prioritize?" },
    ]);
  });

  test("the badge counts a waiting channel once, even when read or pinned, but not archived", async () => {
    const { channels, channel, post, ask, complete } = await setup();
    await post("The build is green.");
    await complete();
    expect(await channels.countWaitingChannels()).toBe(0);
    await ask("Which color?");
    const question = await ask("Which size?");
    await channels.markUserSeen(channel.id, question.sequence);
    await channels.editChannel({ channelId: channel.id, group: "pinned" });
    expect(await channels.countWaitingChannels()).toBe(1);
    await channels.editChannel({ channelId: channel.id, group: "archived" });
    expect(await channels.countWaitingChannels()).toBe(0);
  });

  test("reads and replies persist attention cursors with their receipts", async () => {
    const { channels, channel, post, complete, ask } = await setup();
    const done = await complete();
    const question = await ask("What should we do next?");
    const through = question.sequence;
    expect(await channels.markUserSeen(channel.id, through)).toMatchObject({
      channel: { completedSequence: done.sequence, requestSequence: question.sequence },
      events: [{ type: "read", seenThrough: through }],
    });
    const reply = await post("Build the next batch.", { type: "user" });
    expect(reply).toMatchObject({
      acknowledgedRequest: true,
      channel: { requestSequence: null, inbox: [] },
    });
    expect(reply.channel).toEqual(await catalogOf(channels, channel.id));
    expect(
      (await channels.listMessagesAfter(channel.id)).filter(
        ({ sender }) => sender.type === "system",
      ),
    ).toEqual([done]);
  });

  test("your message reads the channel through itself", async () => {
    const { channels, channel, post } = await setup();
    await post("Found a regression.");
    const reply = await post("Thanks.", { type: "user" });
    expect((await channels.getChannel(channel.id))?.seenThrough).toBe(reply.message.sequence);
  });

  test("the catalog's inbox carries an open request, without reactions, until the user replies", async () => {
    const { channels, channel, post, ask } = await setup();
    const question = await ask("Which color?");
    await channels.setMessageReaction({
      channelId: channel.id,
      sequence: question.sequence,
      agentId: "reviewer-session",
      reaction: "agree",
    });
    expect((await channels.listChannels()).channels[0]?.inbox).toEqual([question]);
    expect((await channels.markUserSeen(channel.id, question.sequence))?.channel.inbox).toEqual([
      question,
    ]);
    expect((await post("Green.", { type: "user" })).channel?.inbox).toEqual([]);
  });

  test("an inbox holds open requests and unread messages for the user, but not handoffs or other member chatter", async () => {
    const { channels, channel, post, ask } = await setup();
    await channels.createMember(channelAgent(channel.id, "member", "Member"));
    await post("@member please check the build.");
    const { message: credit } = await post("The build is green, thanks to @member.");
    await post("@lead The lint pass is done.", { type: "agent", agentId: "member" });
    const { message: answer } = await post("@user The flaky test was a timezone bug.", {
      type: "agent",
      agentId: "member",
    });
    const question = await ask("Ship it?");
    const inbox = async () => (await channels.listChannels()).channels[0]!.inbox;
    expect<ChannelMessage[]>(await inbox()).toEqual([credit, answer, question]);
    const updates: number[] = [];
    for (let index = 0; index <= CHANNEL_INBOX_LIMIT; index++)
      updates.push((await post(`Update ${index}`)).message.sequence);
    // The newest updates up to the limit, and the open request stays.
    expect((await inbox()).map(({ sequence }) => sequence)).toEqual([
      question.sequence,
      ...updates.slice(1),
    ]);
    const read = await channels.markUserSeen(channel.id, updates.at(-1)!);
    expect(read?.channel.inbox).toEqual([question]);
  });

  test("only the lead can request input", async () => {
    const { channels, channel } = await setup();
    const { member } = await channels.createMember(channelAgent(channel.id, "member", "Member"));
    const other = await createStoredChannel(channels, { name: "Other", ...CHANNEL_DEFAULTS });
    const senders = [
      { type: "user" },
      { type: "agent", agentId: member.id },
      { type: "agent", agentId: other.id },
    ] as const;
    for (const sender of senders) {
      await expect(
        channels.appendMessage({
          id: crypto.randomUUID(),
          channelId: channel.id,
          sender,
          content: "Which color?",
          request: true,
        }),
      ).rejects.toThrow("Only the channel lead can request input.");
    }
    expect((await channels.getChannel(channel.id))?.latestSequence).toBe(1);
  });

  test("a rejected reply preserves attention and allocates no sequence number", async () => {
    const { channels, channel, post, ask } = await setup();
    await ask("Please approve.");
    const other = await createStoredChannel(channels, { name: "Other", ...CHANNEL_DEFAULTS });
    const { message: elsewhere } = await channels.appendMessage({
      id: crypto.randomUUID(),
      channelId: other.id,
      sender: { type: "user" },
      content: "Elsewhere.",
    });
    const before = await channels.getSnapshot(channel.id, 100);
    // An ID from another Channel fails the insert after the transaction advanced the sequence.
    await expect(
      channels.appendMessage({
        id: elsewhere.id,
        channelId: channel.id,
        sender: { type: "user" },
        content: "Approved.",
      }),
    ).rejects.toThrow();
    expect(await channels.getSnapshot(channel.id, 100)).toEqual(before);
    expect((await post("Next message")).message.sequence).toBe(2);
  });
});

describe("channel task edits", () => {
  async function setup() {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Outcomes", ...CHANNEL_DEFAULTS });
    const task = { id: "t1", title: "Review", status: "pending" } as const;
    const file = machineFile("/workspace/review.md");
    await channels.shareArtifact({
      channelId: channel.id,
      file,
      title: "Review findings",
      actor: { type: "agent", agentId: channel.id },
    });
    await channels.editTasks(channel.id, { operations: [{ type: "add", task }] });
    return { channels, channel, task, artifactId: workspaceFileId(file) };
  }

  test("only the final batch state can advance revision or complete the list", async () => {
    const { channels, channel } = await setup();
    const before = await channels.getSnapshot(channel.id, 100);
    expect(
      (
        await channels.editTasks(channel.id, {
          operations: [
            { type: "update", taskId: "t1", patch: { status: "done" } },
            { type: "update", taskId: "t1", patch: { status: "pending" } },
          ],
        })
      ).events,
    ).toEqual([]);
    expect(await channels.getSnapshot(channel.id, 100)).toEqual(before);
  });

  test("serialized field edits preserve concurrent outcomes on the same task", async () => {
    const { channels, channel, task, artifactId } = await setup();
    const diff = { added: 18, removed: 4 };
    await Promise.all([
      channels.editTasks(channel.id, {
        operations: [{ type: "update", taskId: task.id, patch: { artifactId } }],
      }),
      channels.editTasks(channel.id, {
        operations: [{ type: "update", taskId: task.id, patch: { diff } }],
      }),
    ]);
    expect((await channels.getChannel(channel.id))?.tasks).toEqual([{ ...task, artifactId, diff }]);
  });

  test("the due check claims only eligible nested check-ins, once across concurrent polls", async () => {
    setSystemTime(new Date("2026-10-23T15:00:00.000Z"));
    onTestFinished(() => setSystemTime());
    const { channels, channel, task } = await setup();
    const checkInAt = "2026-10-23T15:05:00.000Z";
    const nextCheckInAt = "2026-10-23T15:08:00.000Z";
    const ids = ["due", "later", "blocked", "done", "pending", "removed", "unassigned", "cleared"];
    await channels.editTasks(channel.id, {
      operations: [...ids, "yours"].map((id) => ({
        type: "add",
        parentId: task.id,
        task: {
          id,
          title: id,
          status: "in_progress",
          owner: id === "yours" ? "@user" : channel.id,
          checkInAt: id === "later" ? "2026-10-23T15:10:00.000Z" : checkInAt,
        },
      })),
    });
    await channels.editTasks(channel.id, {
      operations: [
        { type: "update", taskId: "blocked", patch: { status: "blocked" } },
        { type: "update", taskId: "done", patch: { status: "done" } },
        { type: "update", taskId: "pending", patch: { status: "pending" } },
        { type: "remove", taskId: "removed" },
        { type: "update", taskId: "unassigned", patch: { owner: null } },
        { type: "update", taskId: "cleared", patch: { checkInAt: null } },
      ],
    });
    expect((await channels.claimDueWakes(new Date("2026-10-23T15:04:59.999Z"))).checkIns).toEqual(
      [],
    );
    const dueAt = new Date(checkInAt);
    const results = await Promise.all([
      channels.claimDueWakes(dueAt),
      channels.claimDueWakes(dueAt),
    ]);
    expect(results.flatMap(({ checkIns }) => checkIns)).toEqual([
      { agentId: channel.id, taskId: "due", title: "due", checkInAt },
    ]);
    const after = (await channels.getChannel(channel.id))!;
    expect(after.tasks[0]!.children!.at(-1)).not.toHaveProperty("checkInAt");
    expect(after.tasks[0]!.children![0]).toEqual({
      id: "due",
      title: "due",
      status: "in_progress",
      owner: agent(channel.id),
      startedAt: "2026-10-23T15:00:00.000Z",
    });
    expect((await channels.claimDueWakes(new Date("2026-10-23T15:06:00.000Z"))).checkIns).toEqual(
      [],
    );
    await channels.editTasks(channel.id, {
      operations: [{ type: "update", taskId: "due", patch: { checkInAt: nextCheckInAt } }],
    });
    expect((await channels.claimDueWakes(new Date("2026-10-23T15:06:00.000Z"))).checkIns).toEqual(
      [],
    );
    expect((await channels.claimDueWakes(new Date(nextCheckInAt))).checkIns).toEqual([
      { agentId: channel.id, taskId: "due", title: "due", checkInAt: nextCheckInAt },
    ]);
  });

  test("out-of-channel references reject added tasks and roll back entire edit batches", async () => {
    const { channels, channel: other, task, artifactId } = await setup();
    const channel = await createStoredChannel(channels, { name: "Other", ...CHANNEL_DEFAULTS });
    await channels.editTasks(channel.id, { operations: [{ type: "add", task }] });
    const before = await channels.getSnapshot(channel.id, 100);
    for (const patch of [{ artifactId }, { owner: other.id }]) {
      await expect(
        channels.editTasks(channel.id, {
          operations: [{ type: "add", task: { ...task, id: "added", ...patch } }],
        }),
      ).rejects.toThrow();
      await expect(
        channels.editTasks(channel.id, {
          operations: [
            { type: "update", taskId: task.id, patch: { status: "done" } },
            { type: "update", taskId: task.id, patch },
          ],
        }),
      ).rejects.toThrow();
      expect(await channels.getSnapshot(channel.id, 100)).toEqual(before);
    }
  });

  test("task owners named by mention are stored by agent ID, and the user as user", async () => {
    const { channels, channel } = await setup();
    const { member } = await channels.createMember(
      channelAgent(channel.id, "designer-id", "Designer"),
    );
    await channels.editTasks(channel.id, {
      operations: [
        { type: "add", task: { id: "t2", title: "Mock", status: "pending", owner: "@designer" } },
        { type: "add", parentId: "t2", task: { id: "t3", title: "Check", status: "pending" } },
        { type: "update", taskId: "t3", patch: { owner: "@lead" } },
        { type: "add", task: { id: "t4", title: "Approve", status: "pending", owner: "@user" } },
      ],
    });
    expect((await channels.getChannel(channel.id))?.tasks.slice(-2)).toMatchObject([
      { owner: agent(member.id), children: [{ owner: agent(channel.id) }] },
      { owner: { type: "user" } },
    ]);
  });

  test("stored owner IDs become user or agent owners at every depth", async () => {
    const database = await createTestDatabase();
    onTestFinished(() => database.close());
    const channels = new ChannelDatabase(database);
    const channel = await createStoredChannel(channels, { name: "Owners", ...CHANNEL_DEFAULTS });
    const ship = { id: "ship", title: "Ship", status: "in_progress" } as const;
    const review = { id: "review", title: "Review", status: "pending" } as const;
    const verify = { id: "verify", title: "Verify", status: "pending" } as const;
    const approve = { id: "approve", title: "Approve", status: "pending" } as const;
    const stored = [
      { ...ship, ownerId: channel.id, children: [{ ...review, ownerId: "reviewer" }, verify] },
      { ...approve, ownerId: "user" },
    ];
    await database`UPDATE channels SET tasks = ${JSON.stringify(stored)} WHERE id = ${channel.id}`;
    await database.unsafe(schema[5]!);
    expect((await channels.getChannel(channel.id))?.tasks).toEqual([
      {
        ...ship,
        owner: agent(channel.id),
        children: [{ ...review, owner: agent("reviewer") }, verify],
      },
      { ...approve, owner: { type: "user" } },
    ]);
  });
});

describe("channel database", () => {
  test("stores structural membership and an ordered transcript", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, {
      name: "Release room",
      directory: "/workspace/project",
      ...CHANNEL_DEFAULTS,
    });
    expect((await channels.getSnapshot(channel.id, 100))?.lead).toMatchObject({
      id: channel.id,
      name: "Lead",
    });
    expect(await channels.listMembers(channel.id)).toEqual([]);
    const critic = channelAgent(channel.id, "critic-session", "Critic");
    const {
      member,
      events: [joinedEvent],
    } = await channels.createMember(critic);
    const joined = joinedEvent!.message;
    await createStoredChannel(channels, { name: "Another room", ...CHANNEL_DEFAULTS });

    const attachments = [{ name: "screenshot.png" }, { name: "flow.mov" }];
    const { message: first } = await channels.appendMessage({
      id: "message-1",
      channelId: channel.id,
      sender: { type: "user" },
      content: "@critic Please check the invitation flow.",
      attachments,
    });
    const second = await channels.appendMessage({
      id: "message-2",
      channelId: channel.id,
      sender: {
        type: "agent",
        agentId: critic.sessionId,
      },
      content: "The empty state is clear.",
    });

    expect(first.sequence).toBe(2);
    expect(first.attachments).toMatchObject(attachments);
    expect(second.channel).toEqual(await catalogOf(channels, channel.id));
    expect(await channels.listMembers(channel.id)).toEqual([member]);
    expect((await channels.listChannels()).members).toEqual([
      { id: member.id, channelId: channel.id, name: "Critic" },
    ]);
    expect((await channels.getChannel(channel.id))?.latestSequence).toBe(3);
    const messages = await channels.listMessagesAfter(channel.id);
    expect(messages.slice(0, 2)).toEqual([joined, first]);
    expect(messages.map(({ sender, content }) => ({ sender, content }))).toEqual([
      {
        sender: { type: "system" },
        content: { type: "member_joined", member },
      },
      {
        sender: { type: "user" },
        content: "@critic Please check the invitation flow.",
      },
      {
        sender: { type: "agent", agentId: critic.sessionId },
        content: "The empty state is clear.",
      },
    ]);
    expect(
      (await channels.listMessagesBefore(channel.id, undefined, 2)).map(({ sequence }) => sequence),
    ).toEqual([2, 3]);
    expect(
      (await channels.listMessagesBefore(channel.id, 3, 2)).map(({ sequence }) => sequence),
    ).toEqual([1, 2]);
  });

  test("serializes concurrent writers on the shared SQLite connection", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, {
      name: "Concurrent room",
      ...CHANNEL_DEFAULTS,
    });

    const changes = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        channels.appendMessage({
          id: `message-${index + 1}`,
          channelId: channel.id,
          sender: { type: "user" },
          content: `Concurrent message ${index + 1}`,
        }),
      ),
    );

    const expectedSequences = Array.from({ length: 12 }, (_, index) => index + 1);
    expect(changes.map(({ message }) => message.sequence)).toEqual(expectedSequences);
    expect(changes.flatMap(({ events }) => events.map(({ revision }) => revision))).toEqual(
      expectedSequences,
    );
    expect((await channels.getChannel(channel.id))?.latestSequence).toBe(12);
    expect((await channels.listMessagesAfter(channel.id)).map(({ sequence }) => sequence)).toEqual(
      expectedSequences,
    );
  });

  test("a message ID taken in one Channel is refused in another", async () => {
    const channels = await openChannels();
    const first = await createStoredChannel(channels, { name: "First", ...CHANNEL_DEFAULTS });
    const second = await createStoredChannel(channels, { name: "Second", ...CHANNEL_DEFAULTS });
    const message = { id: "taken", sender: { type: "user" }, content: "Hi" } as const;
    await channels.appendMessage({ ...message, channelId: first.id });
    await expect(channels.appendMessage({ ...message, channelId: second.id })).rejects.toThrow(
      new RefusalError("Message ID already exists."),
    );
  });

  test("sets and clears one reaction per Agent without changing Channel metadata", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, {
      name: "Reaction room",
      ...CHANNEL_DEFAULTS,
    });
    const reviewerId = "reviewer-session";
    const designerId = "designer-session";
    await channels.appendMessage({
      id: "message-1",
      channelId: channel.id,
      sender: { type: "user" },
      content: "The direction is approved.",
    });
    const channelBeforeReactions = await channels.getChannel(channel.id);

    await Promise.all([
      channels.setMessageReaction({
        channelId: channel.id,
        sequence: 1,
        agentId: reviewerId,
        reaction: "love",
      }),
      channels.setMessageReaction({
        channelId: channel.id,
        sequence: 1,
        agentId: designerId,
        reaction: "done",
      }),
    ]);
    await channels.setMessageReaction({
      channelId: channel.id,
      sequence: 1,
      agentId: reviewerId,
      reaction: "agree",
    });

    const reactions = (await channels.listMessagesAfter(channel.id))[0]?.reactions;
    expect(reactions).toHaveLength(2);
    expect(reactions).toEqual(
      expect.arrayContaining([
        { agentId: designerId, reaction: "done" },
        { agentId: reviewerId, reaction: "agree" },
      ]),
    );
    await channels.setMessageReaction({
      channelId: channel.id,
      sequence: 1,
      agentId: reviewerId,
      reaction: null,
    });
    await channels.setMessageReaction({
      channelId: channel.id,
      sequence: 1,
      agentId: reviewerId,
      reaction: null,
    });
    expect((await channels.listMessagesAfter(channel.id))[0]?.reactions).toEqual([
      { agentId: designerId, reaction: "done" },
    ]);
    expect(await channels.getChannel(channel.id)).toEqual(channelBeforeReactions);
  });

  describe("bookmarks", () => {
    async function setup() {
      const channels = await openChannels();
      const channel = await createStoredChannel(channels, { name: "Notes", ...CHANNEL_DEFAULTS });
      const post = (sender: { type: "user" } | { type: "agent"; agentId: string }) =>
        channels.appendMessage({
          id: crypto.randomUUID(),
          channelId: channel.id,
          sender,
          content: "Noted.",
        });
      await post({ type: "agent", agentId: channel.id });
      await channels.updateChannel(channel.id, { name: "Renamed" });
      await post({ type: "user" });
      const bookmark = (sequence: number, bookmarked = true, channelId = channel.id) =>
        channels.bookmarkMessage({ channelId, sequence, bookmarked });
      const revision = (await channels.getRevision(channel.id))!;
      return { channels, channel: (await channels.getChannel(channel.id))!, revision, bookmark };
    }

    test("persist in order on the snapshot without changing Channel metadata", async () => {
      const { channels, channel, revision, bookmark } = await setup();
      expect(await bookmark(3)).toEqual({
        channelId: channel.id,
        events: [{ type: "bookmarks", bookmarks: [3], revision: revision + 1 }],
      });
      expect((await bookmark(1))?.events).toEqual([
        { type: "bookmarks", bookmarks: [1, 3], revision: revision + 2 },
      ]);
      expect((await bookmark(3, false))?.events).toMatchObject([{ bookmarks: [1] }]);

      expect((await channels.getSnapshot(channel.id, 10))?.bookmarks).toEqual([1]);
      expect(await channels.getChannel(channel.id)).toEqual(channel);
      expect(await channels.getRevision(channel.id)).toBe(revision + 3);
    });

    test("repeating either state changes nothing", async () => {
      const { channels, channel, revision, bookmark } = await setup();
      await bookmark(1);
      expect(await bookmark(1)).toBeNull();
      expect(await bookmark(3, false)).toBeNull();
      expect(await bookmark(9, false)).toBeNull();
      expect(await channels.getRevision(channel.id)).toBe(revision + 1);
    });

    test("only a user's or agent's message in the Channel can be bookmarked", async () => {
      const { bookmark } = await setup();
      await expect(bookmark(2)).rejects.toThrow(RefusalError);
      await expect(bookmark(9)).rejects.toThrow(RefusalError);
      await expect(bookmark(1, true, "missing")).rejects.toThrow("Channel not found.");
    });
  });

  test("tracks independent, monotonic human and Agent read positions", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Planning", ...CHANNEL_DEFAULTS });
    const { member } = await channels.createMember(
      channelAgent(channel.id, "planner-session", "Planner"),
    );
    await channels.appendMessage({
      id: "message-1",
      channelId: channel.id,
      sender: { type: "agent", agentId: channel.id },
      content: "Start with the risks.",
    });

    await channels.markAgentSeen(member.id, 2);
    expect((await channels.getMember("planner-session"))?.seenThrough).toBe(2);
    expect((await channels.getChannel(channel.id))?.seenThrough).toBe(0);
    expect(await channels.markUserSeen(channel.id, 100)).toMatchObject({
      events: [{ type: "read", revision: 3, seenThrough: 2 }],
    });
    expect((await channels.getChannel(channel.id))?.seenThrough).toBe(2);
    await channels.markAgentSeen(member.id, 1);
    expect(await channels.markUserSeen(channel.id, 1)).toBeNull();
    expect(await channels.getRevision(channel.id)).toBe(3);
    expect((await channels.getMember(member.id))?.seenThrough).toBe(2);
    expect((await channels.getChannel(channel.id))?.seenThrough).toBe(2);

    await channels.appendMessage({
      id: "message-2",
      channelId: channel.id,
      sender: { type: "user" },
      content: "Then propose mitigations.",
    });
    expect((await channels.getMember("planner-session"))?.seenThrough).toBe(2);
  });

  test("member edits update the roster without messages and preserve collaboration state", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, {
      name: "Profile room",
      ...CHANNEL_DEFAULTS,
    });
    const { member } = await channels.createMember(
      channelAgent(channel.id, "critic-session", "Critic"),
    );
    const status = { state: "working", text: "Reviewing the direction", workingOn: 1 } as const;
    await channels.markAgentSeen(member.id, 1);
    await channels.setAgentStatus(member.id, status);

    const model = { provider: "copilot", name: "gpt-6", reasoningEffort: "high" };
    const change = await channels.updateMember(member.id, {
      name: "Critic Revised",
      role: "Tests product decisions against user needs.",
      model,
    });

    expect(change).toMatchObject({
      member: {
        name: "Critic Revised",
        role: "Tests product decisions against user needs.",
        model,
        status,
      },
    });
    expect(await channels.getMember(member.id)).toMatchObject({
      name: "Critic Revised",
      model,
      seenThrough: 1,
      status,
    });
    expect((await channels.listChannels()).members).toEqual([
      { id: change.member.id, channelId: channel.id, name: "Critic Revised" },
    ]);
    expect((await channels.listMessagesAfter(channel.id)).map(({ content }) => content)).toEqual([
      { type: "member_joined", member },
    ]);
    const revision = await channels.getRevision(channel.id);
    expect(
      await channels.updateMember(member.id, {
        name: "Critic Revised",
        role: "Tests product decisions against user needs.",
        model: { reasoningEffort: "high", name: "gpt-6", provider: "copilot" },
      }),
    ).toEqual({ channelId: channel.id, events: [], member: change.member });
    expect(await channels.getRevision(channel.id)).toBe(revision);
    expect((await channels.getChannel(channel.id))?.latestSequence).toBe(1);
  });

  test("rejects a conflicting mention handle without changing the member or channel", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Review", ...CHANNEL_DEFAULTS });
    await channels.createMember(channelAgent(channel.id, "reviewer", "Reviewer"));
    const { member } = await channels.createMember(channelAgent(channel.id, "builder", "Builder"));
    const before = await channels.getSnapshot(channel.id, 100);

    await expect(
      channels.updateMember(member.id, { name: "Reviewer", role: "New role" }),
    ).rejects.toThrow("already uses the @reviewer mention");
    await expect(channels.updateMember(member.id, { name: "Lead" })).rejects.toThrow(
      "The intrinsic lead already uses the @lead mention.",
    );
    await expect(channels.updateMember(member.id, { name: "User" })).rejects.toThrow(
      "The @user mention is reserved.",
    );
    await expect(channels.updateMember(member.id, { name: "Everyone" })).rejects.toThrow(
      "The @everyone mention is reserved.",
    );

    expect(await channels.getSnapshot(channel.id, 100)).toEqual(before);
  });

  test("treats equivalent status values as unchanged", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, {
      name: "Status room",
      ...CHANNEL_DEFAULTS,
    });
    const { member } = await channels.createMember(
      channelAgent(channel.id, "critic-session", "Critic"),
    );
    await channels.setAgentStatus(member.id, {
      state: "working",
      text: "Reviewing the direction",
      workingOn: 1,
    });

    expect(
      await channels.setAgentStatus(member.id, {
        workingOn: 1,
        text: "Reviewing the direction",
        state: "working",
      }),
    ).toBeNull();
  });

  test("records metadata and preview messages while task revisions remain quiet", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, {
      name: "Progress room",
      ...CHANNEL_DEFAULTS,
    });
    const { member } = await channels.createMember(
      channelAgent(channel.id, "builder-session", "Builder"),
    );
    const revision = await channels.getRevision(channel.id);

    const edit = await channels.editTasks(channel.id, {
      operations: [
        {
          type: "add",
          task: {
            id: "build",
            title: "Build the product",
            status: "in_progress",
            owner: member.id,
            children: [{ id: "verify", title: "Verify the preview", status: "pending" }],
          },
        },
      ],
    });
    const { tasks } = (await channels.getChannel(channel.id))!;
    expect(edit.events).toEqual([{ type: "tasks", revision: revision! + 1, tasks }]);
    const update = await channels.updateChannel(channel.id, {
      name: "Delivery room",
      purpose: "Ship and validate the product.",
      directory: "/workspace/delivery",
      preview: { kind: "url", url: "http://127.0.0.1:3000" },
    });

    const actor = { type: "agent", agentId: channel.id } as const;
    const messages = update.events.filter((event) => event.type === "message");
    expect(messages.map(({ message }) => message.content)).toEqual([
      { type: "channel_renamed", actor, name: "Delivery room" },
      { type: "channel_purpose_changed", actor, purpose: "Ship and validate the product." },
      { type: "channel_directory_changed", actor, directory: "/workspace/delivery" },
      { type: "preview_changed", actor, preview: { kind: "url", url: "http://127.0.0.1:3000" } },
    ]);
    expect(messages.map(({ message }) => message.sequence)).toEqual([2, 3, 4, 5]);
    expect(messages.map(({ revision }) => revision)).toEqual(
      [2, 3, 4, 5].map((offset) => revision! + offset),
    );
    expect(await channels.getRevision(channel.id)).toBe(revision! + 5);
    expect(await catalogOf(channels, channel.id)).toEqual(update.channel);
    const cleared = await channels.updateChannel(channel.id, { preview: null });
    expect(cleared.events).toMatchObject([
      {
        type: "message",
        revision: revision! + 6,
        message: { content: { type: "preview_changed", actor, preview: null } },
      },
    ]);
    expect(cleared.channel.preview).toBeUndefined();
    expect(await catalogOf(channels, channel.id)).toEqual(cleared.channel);
    expect(
      (await channels.updateChannel(channel.id, { purpose: null })).channel.purpose,
    ).toBeUndefined();
    expect((await channels.listMessagesAfter(channel.id)).at(-1)?.content).toEqual({
      type: "channel_purpose_changed",
      actor: { type: "agent", agentId: channel.id },
      purpose: null,
    });

    await channels.deleteMember(member.id, { type: "user" });
    expect((await channels.getChannel(channel.id))?.tasks).toEqual([
      {
        id: "build",
        title: "Build the product",
        status: "in_progress",
        startedAt: tasks[0]!.startedAt,
        children: [{ id: "verify", title: "Verify the preview", status: "pending" }],
      },
    ]);
  });

  test("a screen preview persists as one idempotent reference and can be replaced by a URL", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, {
      name: "Screen room",
      ...CHANNEL_DEFAULTS,
    });
    const preview = { kind: "screen", screenId: "live-window" } as const;
    const published = await channels.updateChannel(channel.id, { preview });
    expect((await channels.getChannel(channel.id))?.preview).toEqual(preview);
    expect(published.events).toMatchObject([
      { type: "message", message: { content: { type: "preview_changed", preview } } },
    ]);
    expect((await channels.updateChannel(channel.id, { preview: { ...preview } })).events).toEqual(
      [],
    );
    const replaced = await channels.updateChannel(channel.id, {
      preview: { kind: "url", url: "/app" },
    });
    expect(replaced.channel.preview).toEqual({ kind: "url", url: "/app" });
    expect((await channels.listMessagesAfter(channel.id))[0]?.content).toMatchObject({ preview });
  });

  test("an avatar change is announced, and an image is stored by name and served by URL", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Studio", ...CHANNEL_DEFAULTS });
    const actor = { type: "agent", agentId: channel.id } as const;
    const mark = { mark: "M5 12h14M12 5v14", color: "#7c3aed" };
    const image = { image: "avatar-0123456789abcdef.png" };
    const avatar = {
      image: createFileServeUrl(
        machineFile(join(homedir(), ".toy-box", "channels", channel.id, image.image)),
      ),
    };
    await channels.updateChannel(channel.id, { avatar: mark });
    const replaced = await channels.updateChannel(channel.id, { avatar: image });
    expect(await catalogOf(channels, channel.id)).toEqual(replaced.channel);
    expect((await channels.listMessagesAfter(channel.id)).map(({ content }) => content)).toEqual([
      { type: "channel_avatar_changed", actor, avatar: mark },
      { type: "channel_avatar_changed", actor, avatar },
    ]);
    expect((await channels.updateChannel(channel.id, { avatar: { ...image } })).events).toEqual([]);
  });

  test("rejecting a member's provider change leaves the member unchanged", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Models", ...CHANNEL_DEFAULTS });
    const { member } = await channels.createMember(channelAgent(channel.id, "builder", "Builder"));
    await expect(
      channels.updateMember(member.id, {
        name: "Rejected",
        model: { provider: "codex", name: "gpt-6" },
      }),
    ).rejects.toThrow("A member's provider cannot change without losing its session history.");
    expect(await channels.getMember(member.id)).toMatchObject({
      name: "Builder",
      model: member.model,
    });
  });

  test("rejecting a provider change leaves all channel fields unchanged", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Planning", ...CHANNEL_DEFAULTS });
    await expect(
      channels.editChannel({
        channelId: channel.id,
        name: "Rejected name",
        model: { provider: "codex", name: "gpt-6" },
      }),
    ).rejects.toThrow("provider cannot change");
    expect(await catalogOf(channels, channel.id)).toEqual(channel);
  });

  test("changing only the lead model does not create unread channel activity", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Planning", ...CHANNEL_DEFAULTS });

    const change = await channels.editChannel({
      channelId: channel.id,
      model: { provider: "copilot", name: "gpt-6" },
    });

    expect(change).toMatchObject({ channel: { latestSequence: 0 } });
    expect(change.channel.updatedAt).not.toBe(channel.updatedAt);
    expect(change.events).toEqual([
      {
        type: "model",
        revision: 1,
        model: change.channel.model,
        updatedAt: change.channel.updatedAt,
      },
    ]);
    expect(await channels.getRevision(channel.id)).toBe(1);
    expect(await catalogOf(channels, channel.id)).toEqual(change.channel);
    expect(await channels.listMessagesAfter(channel.id)).toEqual([]);
  });

  test("does not repeat unchanged artifact shares", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Artifacts", ...CHANNEL_DEFAULTS });
    await channels.shareArtifact({
      channelId: channel.id,
      file: machineFile("/workspace/plan.md"),
      title: "Implementation plan",
      actor: { type: "user" },
    });
    await channels.shareArtifact({
      channelId: channel.id,
      file: machineFile("/workspace/plan.md"),
      title: "Release plan",
      actor: { type: "user" },
    });
    const revision = await channels.getRevision(channel.id);
    await channels.shareArtifact({
      channelId: channel.id,
      file: machineFile("/workspace/plan.md"),
      title: "Release plan",
      actor: { type: "user" },
    });
    expect(await channels.getRevision(channel.id)).toBe(revision);
    await channels.shareArtifact({
      channelId: channel.id,
      file: sessionFile("designer-session", "plan.md"),
      title: "Design plan",
      actor: { type: "user" },
    });

    expect(await channels.listArtifacts(channel.id)).toEqual([
      {
        id: "machine:/workspace/plan.md",
        file: machineFile("/workspace/plan.md"),
        title: "Release plan",
        sharedAt: expect.any(String),
        url: "/api/serve/machine/workspace/plan.md",
      },
      {
        id: "session:designer-session:plan.md",
        file: sessionFile("designer-session", "plan.md"),
        title: "Design plan",
        sharedAt: expect.any(String),
        url: "/api/serve/designer-session/plan.md",
      },
    ]);
    expect((await channels.getSnapshot(channel.id, 100))?.messages).toHaveLength(3);
  });

  test("removing an artifact unlinks its tasks and posts one transcript message", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Unshare", ...CHANNEL_DEFAULTS });
    const plan = machineFile("/workspace/plan.md");
    const design = sessionFile("designer-session", "design.md");
    for (const [file, title] of [
      [plan, "Plan"],
      [design, "Design"],
    ] as const)
      await channels.shareArtifact({ channelId: channel.id, file, title, actor: { type: "user" } });
    const planId = workspaceFileId(plan);
    const designId = workspaceFileId(design);
    await channels.editTasks(channel.id, {
      operations: [
        { type: "add", task: { id: "draft", title: "Draft", status: "done", artifactId: planId } },
        {
          type: "add",
          task: { id: "review", title: "Review", status: "pending", artifactId: designId },
        },
      ],
    });

    const removal = await channels.removeArtifact(channel.id, planId, { type: "user" });
    expect(removal?.events.map(({ type }) => type)).toEqual(["message"]);
    const [draft, review] = (await channels.getChannel(channel.id))?.tasks ?? [];
    expect(draft).not.toHaveProperty("artifactId");
    expect(review).toMatchObject({ artifactId: designId });
    expect((await channels.listArtifacts(channel.id)).map(({ id }) => id)).toEqual([designId]);
    expect((await channels.listMessagesAfter(channel.id)).at(-1)?.content).toMatchObject({
      type: "artifact_removed",
      actor: { type: "user" },
      artifact: {
        file: plan,
        title: "Plan",
        id: planId,
        url: "/api/serve/machine/workspace/plan.md",
      },
    });
    expect(await channels.removeArtifact(channel.id, planId, { type: "user" })).toBeNull();
  });

  test("deleting a member retains sender attribution in prior messages", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, {
      name: "Durable log",
      ...CHANNEL_DEFAULTS,
    });
    const { member } = await channels.createMember(
      channelAgent(channel.id, "reviewer-session", "Reviewer"),
    );
    await channels.appendMessage({
      id: "message-1",
      channelId: channel.id,
      sender: {
        type: "agent",
        agentId: member.id,
      },
      content: "The contract is coherent.",
    });

    expect(await channels.deleteMember(member.id, { type: "user" })).toMatchObject({
      member: { id: member.id, name: "Reviewer" },
    });
    const messages = await channels.listMessagesAfter(channel.id);
    expect(messages.find(({ id }) => id === "message-1")?.sender).toEqual({
      type: "agent",
      agentId: member.id,
    });
    expect(messages.at(-1)?.content).toEqual({
      type: "member_left",
      actor: { type: "user" },
      member,
    });
  });
});

describe("channel message search", () => {
  test("finds one channel's user and agent messages by any word, best first", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Search", ...CHANNEL_DEFAULTS });
    const other = await createStoredChannel(channels, { name: "Other", ...CHANNEL_DEFAULTS });
    const post = (
      content: string,
      sender: { type: "user" } | ReturnType<typeof agent> = { type: "user" },
      channelId = channel.id,
    ) => channels.appendMessage({ id: crypto.randomUUID(), channelId, sender, content });
    await post("Note IDs are the creation time, never random ones.");
    await post("Let's check publish.yml before the release.", agent(channel.id));
    await post("The release notes are ready.");
    await post(`${"Filler words. ".repeat(30)}The release moved to Friday.`);
    await post("Random IDs everywhere.", { type: "user" }, other.id);
    await channels.createMember(channelAgent(channel.id, "random", "Random"));

    expect(await channels.searchMessages(channel.id, "random IDs")).toMatchObject([
      {
        sequence: 1,
        sender: { type: "user" },
        excerpt: "Note IDs are the creation time, never random ones.",
      },
    ]);
    const ranked = await channels.searchMessages(channel.id, "release publish.yml");
    expect(ranked.map(({ sequence }) => sequence)).toEqual([2, 3, 4]);
    expect(ranked[0]!.sender).toEqual(agent(channel.id));
    expect(ranked[2]!.excerpt).toMatch(/^….*The release moved to Friday\.$/);
    // Words are phrases, so punctuation and FTS5 operators only narrow a match.
    expect(await channels.searchMessages(channel.id, 'NOT "publish.yml"? (*')).toMatchObject([
      { sequence: 2 },
    ]);
    expect(await channels.searchMessages(channel.id, ' "" ')).toEqual([]);
  });

  test("a match shows the next authored message's opening when someone else wrote it", async () => {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Replies", ...CHANNEL_DEFAULTS });
    const post = (content: string, sender: { type: "user" } | ReturnType<typeof agent>) =>
      channels.appendMessage({ id: crypto.randomUUID(), channelId: channel.id, sender, content });
    await post("Which proposal ships first?", agent(channel.id));
    await channels.createMember(channelAgent(channel.id, "member", "Member"));
    await post(`Yes. ${"Ship it today. ".repeat(10)}`, { type: "user" });
    await post("One more proposal for later.", agent(channel.id));
    await post("Noted.", agent("member"));
    await post("A last proposal.", agent("member"));
    await post("Done.", agent("member"));

    const matches = await channels.searchMessages(channel.id, "proposal");
    expect(Object.fromEntries(matches.map(({ sequence, next }) => [sequence, next]))).toEqual({
      1: {
        sequence: 3,
        sender: { type: "user" },
        excerpt: `Yes. ${"Ship it today. ".repeat(7)}Ship it…`,
      },
      4: { sequence: 5, sender: agent("member"), excerpt: "Noted." },
      6: undefined,
    });
  });

  test("the index follows user and agent messages through a channel's deletion", async () => {
    const database = await createTestDatabase();
    onTestFinished(() => database.close());
    const channels = new ChannelDatabase(database);
    const channel = await createStoredChannel(channels, { name: "Gone", ...CHANNEL_DEFAULTS });
    await channels.createMember(channelAgent(channel.id, "member", "Member"));
    await channels.appendMessage({
      id: crypto.randomUUID(),
      channelId: channel.id,
      sender: { type: "user" },
      content: "Searchable words.",
    });
    // Rank 1 compares the index with the messages it covers, so a missed write fails the check.
    const check = () =>
      database`INSERT INTO channel_message_search(channel_message_search, rank) VALUES ('integrity-check', 1)`;
    await check();
    await channels.deleteChannel(channel.id);
    await check();
  });
});

describe("channel routines", () => {
  async function setup() {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, { name: "Watch", ...CHANNEL_DEFAULTS });
    return { channels, channel };
  }

  /** A local wall-clock time, so hourly cron boundaries hold in any time zone. */
  function localTime(hours: number, minutes = 0): Date {
    return new Date(2026, 8, 29, hours, minutes);
  }

  test("a lead adds, changes, and deletes routines with one transcript message each", async () => {
    const { channels, channel } = await setup();
    const standup = await channels.setRoutine(channel.id, {
      title: "CI",
      schedule: "0 9 * * 1-5",
      prompt: "Check CI",
    });
    const review = await channels.setRoutine(channel.id, {
      title: "Review",
      schedule: "0 16 * * 5",
      prompt: "Review the week",
    });
    const changed = await channels.setRoutine(channel.id, {
      routineId: standup.routine.id,
      title: "CI",
      schedule: "0 9 * * 1-5",
      prompt: "Check CI and new issues",
    });
    await channels.deleteRoutine(channel.id, review.routine.id);

    expect((await channels.listMessagesAfter(channel.id)).map(({ content }) => content)).toEqual([
      { type: "routine_scheduled", routine: standup.routine },
      { type: "routine_scheduled", routine: review.routine },
      { type: "routine_edited", routine: changed.routine },
      { type: "routine_deleted", routine: review.routine },
    ]);
    expect((await channels.getSnapshot(channel.id, 100))?.routines).toEqual([changed.routine]);
  });

  test("an identical change and a repeated deletion leave the transcript alone", async () => {
    const { channels, channel } = await setup();
    const input = { title: "CI", schedule: "0 9 * * *", prompt: "Check CI" };
    const { routine } = await channels.setRoutine(channel.id, input);
    const unchanged = await channels.setRoutine(channel.id, { routineId: routine.id, ...input });
    await channels.deleteRoutine(channel.id, routine.id);

    expect(unchanged.events).toEqual([]);
    expect(await channels.deleteRoutine(channel.id, routine.id)).toBeNull();
    expect((await channels.getChannel(channel.id))?.latestSequence).toBe(2);
  });

  test("routine edits require an existing routine", async () => {
    const { channels, channel } = await setup();
    const routine = { title: "CI", schedule: "0 9 * * *", prompt: "Check CI" };

    await expect(
      channels.setRoutine(channel.id, { ...routine, routineId: "missing" }),
    ).rejects.toThrow("Routine not found");
  });

  test("a due routine is claimed once, and runs missed while stopped collapse into one", async () => {
    const { channels, channel } = await setup();
    setSystemTime(localTime(10, 30));
    onTestFinished(() => setSystemTime());
    await channels.setRoutine(channel.id, {
      title: "CI",
      schedule: "0 * * * *",
      prompt: "Check CI",
    });
    const due = [{ channelId: channel.id, title: "CI", prompt: "Check CI" }];

    expect((await channels.claimDueWakes(localTime(10, 59))).routines).toEqual([]);
    expect((await channels.claimDueWakes(localTime(14, 10))).routines).toEqual(due);
    expect((await channels.claimDueWakes(localTime(14, 10))).routines).toEqual([]);
    expect((await channels.claimDueWakes(localTime(15))).routines).toEqual(due);
  });
});

describe("channel threads", () => {
  async function setup() {
    const channels = await openChannels();
    const channel = await createStoredChannel(channels, {
      name: "Threads",
      ...CHANNEL_DEFAULTS,
    });
    return { channels, channel };
  }

  test("only transcript posts affect Channel attention, including requests", async () => {
    const { channels, channel } = await setup();
    const root = await channels.appendMessage({
      id: "request-root",
      channelId: channel.id,
      sender: { type: "user" },
      content: "Review this decision.",
    });

    await expect(
      channels.appendMessage({
        id: "hidden-request",
        channelId: channel.id,
        sender: agent(channel.id),
        content: "Should we ship this?",
        request: true,
        threadRootSequence: root.message.sequence,
      }),
    ).rejects.toThrow("A request in a thread must also be posted to the Channel.");

    const request = await channels.appendMessage({
      id: "visible-request",
      channelId: channel.id,
      sender: agent(channel.id),
      content: "Should we ship this?",
      request: true,
      threadRootSequence: root.message.sequence,
      alsoPostToChannel: true,
    });

    expect(request.events).toMatchObject([
      { type: "message", message: { sequence: request.message.sequence } },
    ]);
    expect((await channels.getChannel(channel.id))?.requestSequence).toBe(request.message.sequence);

    const note = await channels.appendMessage({
      id: "channel-update",
      channelId: channel.id,
      sender: agent(channel.id),
      content: "An update for the Channel.",
    });
    const hidden = await channels.appendMessage({
      id: "thread-update",
      channelId: channel.id,
      sender: agent(channel.id),
      content: "@user An update for the thread only.",
      threadRootSequence: root.message.sequence,
    });
    expect(hidden.channel?.inbox).toEqual([request.message, note.message]);

    const answer = {
      channelId: channel.id,
      sender: { type: "user" as const },
      content: "Ready.",
      threadRootSequence: root.message.sequence,
    };
    const threadOnly = await channels.appendMessage({ ...answer, id: "thread-answer" });
    expect(threadOnly.acknowledgedRequest).toBe(false);
    expect(threadOnly.channel?.inbox).toEqual([request.message, note.message]);
    expect(await channels.getChannel(channel.id)).toMatchObject({
      requestSequence: request.message.sequence,
      seenThrough: root.message.sequence,
    });
    expect((await channels.getThread(channel.id, root.message.sequence))?.thread.seenThrough).toBe(
      threadOnly.message.sequence,
    );

    const crossPost = await channels.appendMessage({
      ...answer,
      id: "channel-answer",
      alsoPostToChannel: true,
    });
    expect(crossPost.acknowledgedRequest).toBe(true);
    expect(crossPost.channel).toMatchObject({
      requestSequence: null,
      seenThrough: crossPost.message.sequence,
      inbox: [],
    });
  });

  test("thread-only replies stay out of transcript pages and carry independent unread state", async () => {
    const { channels, channel } = await setup();
    const root = await channels.appendMessage({
      id: "root",
      channelId: channel.id,
      sender: { type: "user" },
      content: "Review this decision.",
    });
    const reply = await channels.appendMessage({
      id: "reply",
      channelId: channel.id,
      sender: agent("reviewer"),
      content: "I agree.",
      threadRootSequence: root.message.sequence,
    });
    const thread = {
      rootSequence: root.message.sequence,
      replyCount: 1,
      latestSequence: reply.message.sequence,
      seenThrough: root.message.sequence,
    };

    expect(reply.events).toEqual([
      {
        type: "thread_message",
        message: reply.message,
        thread,
        revision: 2,
      },
    ]);
    expect((await channels.getSnapshot(channel.id, 100))?.messages).toEqual([root.message]);
    expect((await channels.getSnapshot(channel.id, 100))?.threads).toEqual([thread]);
    expect((await channels.getHistory(channel.id, 100))?.messages).toEqual([root.message]);
    expect(await channels.getThread(channel.id, root.message.sequence)).toEqual({
      revision: 2,
      root: root.message,
      replies: [reply.message],
      thread,
    });
    expect((await channels.getChannel(channel.id))?.seenThrough).toBe(root.message.sequence);

    const read = await channels.markThreadSeen(
      channel.id,
      root.message.sequence,
      reply.message.sequence,
    );
    expect(read?.thread.seenThrough).toBe(reply.message.sequence);
    expect(read?.change?.events).toEqual([
      {
        type: "thread_read",
        rootSequence: root.message.sequence,
        seenThrough: reply.message.sequence,
        revision: 3,
      },
    ]);
    expect((await channels.getChannel(channel.id))?.seenThrough).toBe(root.message.sequence);
  });

  test("cross-posted replies appear once in the main transcript and link back to the thread", async () => {
    const { channels, channel } = await setup();
    const root = await channels.appendMessage({
      id: "root",
      channelId: channel.id,
      sender: { type: "user" },
      content: "Review this decision.",
    });
    const reply = await channels.appendMessage({
      id: "reply",
      channelId: channel.id,
      sender: agent("reviewer"),
      content: "This needs wider attention.",
      threadRootSequence: root.message.sequence,
      alsoPostToChannel: true,
    });

    expect(reply.message).toMatchObject({
      threadRootSequence: root.message.sequence,
      alsoPostToChannel: true,
    });
    expect(reply.events[0]).toMatchObject({
      type: "message",
      message: {
        threadRootSequence: root.message.sequence,
        alsoPostToChannel: true,
      },
      thread: {
        rootSequence: root.message.sequence,
        replyCount: 1,
        latestSequence: reply.message.sequence,
        seenThrough: root.message.sequence,
      },
    });
    expect((await channels.getSnapshot(channel.id, 100))?.messages).toEqual([
      root.message,
      reply.message,
    ]);
  });

  test("thread summaries retain roots outside the loaded transcript window", async () => {
    const { channels, channel } = await setup();
    const root = await channels.appendMessage({
      id: "root",
      channelId: channel.id,
      sender: { type: "user" },
      content: "An older root.",
    });
    const reply = await channels.appendMessage({
      id: "reply",
      channelId: channel.id,
      sender: agent("reviewer"),
      content: "A thread reply.",
      threadRootSequence: root.message.sequence,
    });
    for (let sequence = 0; sequence < 101; sequence++) {
      await channels.appendMessage({
        id: `main-${sequence}`,
        channelId: channel.id,
        sender: { type: "user" },
        content: `Main transcript ${sequence}.`,
      });
    }

    const snapshot = await channels.getSnapshot(channel.id, 100);
    expect(snapshot?.messages).toHaveLength(100);
    expect(snapshot?.messages.some(({ sequence }) => sequence === root.message.sequence)).toBe(
      false,
    );
    expect(snapshot?.threads).toEqual([
      {
        rootSequence: root.message.sequence,
        replyCount: 1,
        latestSequence: reply.message.sequence,
        seenThrough: root.message.sequence,
      },
    ]);
  });

  test("only top-level conversation messages in the same Channel can root replies", async () => {
    const { channels, channel } = await setup();
    const other = await createStoredChannel(channels, { name: "Other", ...CHANNEL_DEFAULTS });
    const system = await channels.editTasks(channel.id, {
      operations: [{ type: "add", task: { id: "done", title: "Done", status: "done" } }],
    });
    const systemMessage = system.events.find((event) => event.type === "message");
    if (!systemMessage || systemMessage.message.sender.type !== "system") {
      throw new Error("Expected task completion to append a system message.");
    }
    const root = await channels.appendMessage({
      id: "root",
      channelId: channel.id,
      sender: { type: "user" },
      content: "Root.",
    });
    const reply = await channels.appendMessage({
      id: "reply",
      channelId: channel.id,
      sender: agent("reviewer"),
      content: "Reply.",
      threadRootSequence: root.message.sequence,
    });
    await channels.appendMessage({
      id: "other-first",
      channelId: other.id,
      sender: { type: "user" },
      content: "Other message.",
    });
    await channels.appendMessage({
      id: "other-second",
      channelId: other.id,
      sender: { type: "user" },
      content: "Another message.",
    });
    await channels.appendMessage({
      id: "other-third",
      channelId: other.id,
      sender: { type: "user" },
      content: "One more message.",
    });
    const otherRoot = await channels.appendMessage({
      id: "other-root",
      channelId: other.id,
      sender: { type: "user" },
      content: "Other root.",
    });

    for (const rootSequence of [
      systemMessage.message.sequence,
      otherRoot.message.sequence,
      reply.message.sequence,
      999,
    ]) {
      await expect(
        channels.appendMessage({
          id: `invalid-${rootSequence}`,
          channelId: channel.id,
          sender: agent("reviewer"),
          content: "Invalid reply.",
          threadRootSequence: rootSequence,
        }),
      ).rejects.toThrow(RefusalError);
    }
    await expect(
      channels.appendMessage({
        id: "invalid-cross-post",
        channelId: channel.id,
        sender: agent("reviewer"),
        content: "Invalid cross-post.",
        alsoPostToChannel: true,
      }),
    ).rejects.toThrow("Only a thread reply can also be sent to the channel.");
  });
});
