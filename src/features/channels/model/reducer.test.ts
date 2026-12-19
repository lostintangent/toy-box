import { expect, test } from "bun:test";
import { machineFile, sessionFile } from "@files/model";
import {
  channelLead,
  type ChannelConversationMessage,
  type ChannelSystemMessageContent,
  type ChannelState,
  type ChannelTask,
} from ".";
import { mergeChannelMessages, reduceChannelState } from "./reducer";

const model = { provider: "copilot", name: "gpt-5.5" };
const message = (sequence: number): ChannelConversationMessage => ({
  id: `message-${sequence}`,
  sequence,
  sender: { type: "user" },
  content: `Message ${sequence}`,
  timestamp: "2026-10-03T20:00:00.000Z",
});

function snapshot(): ChannelState {
  return {
    channel: {
      id: "channel",
      name: "Studio",
      model: { provider: "codex", name: "gpt-5.5" },
      tasks: [],
      latestSequence: 101,
      seenThrough: 0,
      requestSequence: null,
      completedSequence: null,
      updatedAt: "2026-10-03T20:00:00.000Z",
    },
    revision: 101,
    lead: channelLead("channel"),
    members: [],
    messages: [message(1), message(101)],
    threads: [],
    artifacts: [],
    routines: [],
    bookmarks: [],
  };
}

test("recovery snapshots replace stale older history", () => {
  const previous = snapshot();
  const current = {
    ...previous,
    revision: 103,
    messages: [message(101)],
  };
  expect(reduceChannelState(previous, { type: "snapshot", state: current })).toBe(current);
});

function system(sequence: number, content: ChannelSystemMessageContent) {
  return {
    type: "message" as const,
    revision: sequence,
    message: {
      id: `system-${sequence}`,
      sequence,
      sender: { type: "system" as const },
      content,
      timestamp: "2026-10-03T21:00:00.000Z",
    },
  };
}

test("quiet tasks and model changes advance the cursor without creating transcript activity", () => {
  const previous = snapshot();
  previous.channel.requestSequence = 100;
  previous.channel.completedSequence = 101;
  const tasks = [
    {
      id: "build",
      title: "Build",
      status: "in_progress" as const,
      artifactId: "machine:/workspace/design.md",
      diff: { added: 12, removed: 3 },
    },
  ];
  const tasked = reduceChannelState(previous, { type: "tasks", revision: 102, tasks });
  expect(tasked.channel).toEqual({ ...previous.channel, tasks });
  expect(tasked.messages).toBe(previous.messages);
  const event = {
    type: "model" as const,
    revision: 103,
    model: { provider: "codex" as const, name: "gpt-5.5-mini" },
    updatedAt: "2026-10-03T21:00:00.000Z",
  };
  const changed = reduceChannelState(tasked, event);
  expect(changed.channel).toEqual({
    ...tasked.channel,
    model: event.model,
    updatedAt: event.updatedAt,
  });
  expect(changed.revision).toBe(103);
  expect(changed.messages).toBe(previous.messages);
  for (const revision of [event.revision, event.revision - 1]) {
    expect(reduceChannelState(changed, { ...event, revision })).toBe(changed);
  }
});

test("metadata messages update the public channel alongside transcript activity", () => {
  const actor = { type: "user" as const };
  const avatar = { image: "/api/serve/machine/channels/channel/avatar-0123.png" };
  const events = [
    system(102, { type: "channel_renamed", actor, name: "Release" }),
    system(103, { type: "channel_purpose_changed", actor, purpose: "Ship it" }),
    system(104, { type: "channel_directory_changed", actor, directory: "/work" }),
    system(105, { type: "preview_changed", actor, preview: { kind: "url", url: "/preview" } }),
    system(106, { type: "channel_avatar_changed", actor, avatar }),
  ];
  const changed = events.reduce(reduceChannelState, snapshot());
  expect(changed.channel).toMatchObject({
    name: "Release",
    purpose: "Ship it",
    directory: "/work",
    preview: { kind: "url", url: "/preview" },
    avatar,
    latestSequence: 106,
    updatedAt: events[0]!.message.timestamp,
  });
  const cleared = [
    system(107, { type: "channel_purpose_changed", actor, purpose: null }),
    system(108, { type: "channel_directory_changed", actor, directory: null }),
    system(109, { type: "preview_changed", actor, preview: null }),
  ].reduce(reduceChannelState, changed);
  expect([cleared.channel.purpose, cleared.channel.directory, cleared.channel.preview]).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
  expect(cleared.messages.slice(-8).map(({ sequence }) => sequence)).toEqual([
    102, 103, 104, 105, 106, 107, 108, 109,
  ]);
});

test("a request's cursor survives completion, reactions, reading, and paging, and clears on the user's next message", () => {
  const otherReaction = { agentId: "designer", reaction: "done" as const };
  const question = {
    ...message(102),
    sender: { type: "agent" as const, agentId: "channel" },
    reactions: [otherReaction],
    request: true as const,
  };
  const previous = snapshot();
  previous.channel.requestSequence = 1;
  const requested = reduceChannelState(previous, {
    type: "message",
    revision: 102,
    message: question,
  });
  expect(requested.channel.requestSequence).toBe(102);
  const completed = reduceChannelState(requested, system(104, { type: "tasks_completed" }));
  expect(completed.channel.completedSequence).toBe(104);
  const reactions = (state: ChannelState) =>
    state.messages.find(({ sequence }) => sequence === question.sequence)?.reactions;
  const agreed = reduceChannelState(completed, {
    type: "reaction",
    revision: 105,
    sequence: 102,
    agentId: "reviewer",
    reaction: "agree",
  });
  expect(reactions(agreed)).toEqual([otherReaction, { agentId: "reviewer", reaction: "agree" }]);
  const loved = reduceChannelState(agreed, {
    type: "reaction",
    revision: 106,
    sequence: 102,
    agentId: "reviewer",
    reaction: "love",
  });
  expect(reactions(loved)).toEqual([otherReaction, { agentId: "reviewer", reaction: "love" }]);
  const cleared = reduceChannelState(loved, {
    type: "reaction",
    revision: 107,
    sequence: 102,
    agentId: "reviewer",
    reaction: null,
  });
  expect(reactions(cleared)).toEqual([otherReaction]);
  const none = reduceChannelState(cleared, {
    type: "reaction",
    revision: 108,
    sequence: 102,
    agentId: "designer",
    reaction: null,
  });
  expect(reactions(none)).toBeUndefined();
  const paged = {
    ...none,
    channel: { ...none.channel, latestSequence: 200 },
    messages: [message(200)],
    revision: 200,
  };
  const read = reduceChannelState(paged, {
    type: "read",
    revision: 201,
    seenThrough: 200,
  });
  expect(read.channel).toMatchObject({
    seenThrough: 200,
    completedSequence: 104,
    requestSequence: 102,
  });
  const unloaded = reduceChannelState(read, {
    type: "reaction",
    revision: 202,
    sequence: 102,
    agentId: "reviewer",
    reaction: "love",
  });
  expect(unloaded.messages).toEqual(paged.messages);
  const replied = reduceChannelState(unloaded, {
    type: "message",
    revision: 203,
    message: message(201),
  });
  expect(replied.channel.requestSequence).toBeNull();
});

test("a resume confirms the replayed state without replacing it", () => {
  const previous = snapshot();
  expect(reduceChannelState(previous, { type: "resumed" })).toBe(previous);
});

test("thread-only replies update thread state without entering the main transcript", () => {
  const previous = snapshot();
  const reply = {
    ...message(102),
    sender: { type: "agent" as const, agentId: "reviewer" },
    threadRootSequence: 1,
  };
  const thread = {
    rootSequence: 1,
    replyCount: 1,
    latestSequence: 102,
    seenThrough: 1,
  };
  const updated = reduceChannelState(previous, {
    type: "thread_message",
    revision: 102,
    message: reply,
    thread,
  });
  expect(updated.messages).toBe(previous.messages);
  expect(updated.threads).toEqual([thread]);
  expect(updated.channel.latestSequence).toBe(102);

  const read = reduceChannelState(updated, {
    type: "thread_read",
    revision: 103,
    rootSequence: 1,
    seenThrough: 102,
  });
  expect(read.messages).toBe(previous.messages);
  expect(read.threads[0]?.seenThrough).toBe(102);
  expect(read.channel.seenThrough).toBe(previous.channel.seenThrough);
});

test("cross-posted replies enter the transcript and update their thread summary", () => {
  const previous = snapshot();
  const reply = {
    ...message(102),
    sender: { type: "agent" as const, agentId: "reviewer" },
    threadRootSequence: 1,
    alsoPostToChannel: true as const,
  };
  const thread = {
    rootSequence: 1,
    replyCount: 1,
    latestSequence: 102,
    seenThrough: 1,
  };
  const updated = reduceChannelState(previous, {
    type: "message",
    revision: 102,
    message: reply,
    thread,
  });
  expect(updated.messages.at(-1)).toEqual(reply);
  expect(updated.threads).toEqual([thread]);
});

test("member departure recursively releases its task ownership and nobody else's", () => {
  const member = { channelId: "channel", id: "reviewer", name: "Reviewer", model };
  const owner = { type: "agent", agentId: member.id } as const;
  const lead = { type: "agent", agentId: "channel" } as const;
  const user = { type: "user" } as const;
  const outcome = { artifactId: "session:reviewer:review.md", diff: { added: 12, removed: 3 } };
  const previous = snapshot();
  previous.members = [member];
  previous.channel.tasks = [
    {
      id: "release",
      title: "Release",
      status: "in_progress",
      owner,
      children: [
        { id: "review", title: "Review", status: "pending", owner, ...outcome },
        { id: "ship", title: "Ship", status: "pending", owner: lead },
        { id: "approve", title: "Approve", status: "pending", owner: user },
      ],
    },
  ];
  const departed = reduceChannelState(
    previous,
    system(102, { type: "member_left", actor: { type: "user" }, member }),
  );
  expect(departed.members).toEqual([]);
  expect(departed.channel.tasks).toEqual([
    {
      id: "release",
      title: "Release",
      status: "in_progress",
      children: [
        { id: "review", title: "Review", status: "pending", ...outcome },
        { id: "ship", title: "Ship", status: "pending", owner: lead },
        { id: "approve", title: "Approve", status: "pending", owner: user },
      ],
    },
  ]);
  expect(previous.channel.tasks[0]!.owner).toBe(owner);
});

test("a pending post's echo replaces it by identity across interleaved commits", () => {
  const previous = snapshot();
  previous.messages[0] = { ...message(1), sender: { type: "agent", agentId: "channel" } };
  previous.channel.requestSequence = 1;
  const local = { ...message(102), id: "local", content: "Still sending" };
  const second = { ...message(103), id: "second" };
  const pending = { ...previous, messages: [...previous.messages, local, second] };

  const concurrent = { ...message(102), sender: { type: "agent" as const, agentId: "channel" } };
  const interleaved = reduceChannelState(pending, {
    type: "message",
    revision: 102,
    message: concurrent,
  });
  const committedSecond = { ...message(103), id: second.id };
  const acknowledged = reduceChannelState(interleaved, {
    type: "message",
    revision: 103,
    message: committedSecond,
  });
  const echo = {
    type: "message" as const,
    revision: 104,
    message: { ...message(104), id: local.id },
  };
  const next = reduceChannelState(acknowledged, echo);
  expect(next.messages).toEqual([...previous.messages, concurrent, committedSecond, echo.message]);
  expect(next.messages[0]).toBe(previous.messages[0]);
  expect(next.revision).toBe(104);
  expect(next.channel).toMatchObject({
    latestSequence: 104,
    requestSequence: null,
    updatedAt: echo.message.timestamp,
  });
  expect(reduceChannelState(next, echo)).toBe(next);
});

test("member edits replace and reorder profiles without duplicating membership or transcript", () => {
  const reviewer = {
    channelId: "channel",
    id: "reviewer",
    name: "Reviewer",
    role: "Old role",
    model,
  };
  const builder = { channelId: "channel", id: "builder", name: "Builder", model };
  const joined = [
    system(102, { type: "member_joined", member: reviewer }),
    system(103, { type: "member_joined", member: builder }),
  ].reduce(reduceChannelState, snapshot());
  expect(joined.members).toEqual([builder, reviewer]);
  const updated = { channelId: "channel", id: "reviewer", name: "Architect", model };
  const edited = reduceChannelState(joined, { type: "member", revision: 104, member: updated });
  expect(edited.members).toEqual([updated, builder]);
  expect(edited.messages).toBe(joined.messages);
  expect(joined.members).toEqual([builder, reviewer]);
});

test.each(["channel", "reviewer"])(
  "status updates %s without changing membership or history",
  (agentId) => {
    const previous = snapshot();
    previous.members = [{ channelId: "channel", id: "reviewer", name: "Reviewer", model }];
    const status = { state: "working" as const, text: "Reviewing", lookingAt: 1 };
    const next = reduceChannelState(previous, {
      type: "status",
      revision: 102,
      agentId,
      status,
    });
    expect([next.lead, ...next.members].find(({ id }) => id === agentId)?.status).toEqual(status);
    expect(next.members.map(({ id }) => id)).toEqual(["reviewer"]);
    expect(next.messages).toBe(previous.messages);
    expect(next.artifacts).toBe(previous.artifacts);
    const cleared = reduceChannelState(next, { type: "status", revision: 103, agentId });
    expect(
      [cleared.lead, ...cleared.members].find(({ id }) => id === agentId)?.status,
    ).toBeUndefined();
    expect([next.lead, ...next.members].find(({ id }) => id === agentId)?.status).toBe(status);
  },
);

test("sharing an artifact preserves its public URL and original share time when retitled", () => {
  const artifact = {
    file: machineFile("/workspace/plan.md"),
    title: "Plan",
    url: "/api/serve/machine/workspace/plan.md",
  };
  const shared = system(102, { type: "artifact_shared", actor: { type: "user" }, artifact });
  const first = reduceChannelState(snapshot(), shared);
  const retitled = system(103, {
    type: "artifact_shared",
    actor: { type: "user" },
    artifact: { ...artifact, title: "Release plan" },
  });
  retitled.message.timestamp = "2026-10-04T21:00:00.000Z";
  const next = reduceChannelState(first, retitled);
  const id = "machine:/workspace/plan.md";
  expect(first.artifacts).toEqual([{ ...artifact, id, sharedAt: shared.message.timestamp }]);
  expect(next.artifacts).toEqual([
    { ...artifact, id, title: "Release plan", sharedAt: shared.message.timestamp },
  ]);
});

test("routine messages add, change in place, and delete routines", () => {
  const standup = { id: "standup", title: "CI", schedule: "0 9 * * 1-5", prompt: "Check CI" };
  const review = { ...standup, id: "review", title: "Review", prompt: "Review the week" };
  const added = [
    system(102, { type: "routine_scheduled", routine: standup }),
    system(103, { type: "routine_scheduled", routine: review }),
  ].reduce(reduceChannelState, snapshot());
  const edited = { ...standup, prompt: "Check CI and new issues" };
  const changed = reduceChannelState(
    added,
    system(104, { type: "routine_edited", routine: edited }),
  );
  const removed = reduceChannelState(
    changed,
    system(105, { type: "routine_deleted", routine: review }),
  );
  expect(added.routines).toEqual([standup, review]);
  expect(changed.routines).toEqual([edited, review]);
  expect(removed.routines).toEqual([edited]);
});

test("removing an artifact drops only its shared entry and unlinks tasks that point at it", () => {
  const [planId, designId] = ["machine:/workspace/plan.md", "session:designer-session:design.md"];
  const plan = { id: planId, file: machineFile("/workspace/plan.md"), title: "Plan" };
  const design = {
    id: designId,
    file: sessionFile("designer-session", "design.md"),
    title: "Design",
  };
  const notes: ChannelTask = { id: "notes", title: "Notes", status: "done" };
  const tasks: ChannelTask[] = [
    { id: "draft", title: "Draft", status: "done", artifactId: planId },
    {
      id: "review",
      title: "Review",
      status: "pending",
      artifactId: designId,
      children: [{ ...notes, artifactId: planId }],
    },
  ];
  const sharedAt = "2026-10-03T20:00:00.000Z";
  const removed = reduceChannelState(
    {
      ...snapshot(),
      channel: { ...snapshot().channel, tasks },
      artifacts: [
        { ...plan, sharedAt },
        { ...design, sharedAt },
      ],
    },
    system(102, { type: "artifact_removed", actor: { type: "user" }, artifact: plan }),
  );
  expect(removed.artifacts).toEqual([{ ...design, sharedAt }]);
  expect(removed.channel.tasks).toEqual([
    { id: "draft", title: "Draft", status: "done" },
    { ...tasks[1], children: [notes] },
  ]);
});

test("history merges by identity and sequence without replacing current values", () => {
  const current = message(2);
  const earlier = message(1);
  const stale = { ...current, content: "Stale" };
  const page = [earlier, stale];
  const merged = mergeChannelMessages([current], page);
  expect(merged).toEqual([earlier, current]);
  expect(mergeChannelMessages(merged, page)).toBe(merged);
});
