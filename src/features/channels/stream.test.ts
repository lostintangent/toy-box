import { expect, onTestFinished, spyOn, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { channelLead, type ChannelConversationMessage } from "./model";
import type { ChannelSubscriptionEvent, ChannelState } from "./model";
import { channelQueries, type ChannelQueryData, type ChannelThreadQueryData } from "./queries";
import { channelMutations } from "./mutations";
import { mergeChannelMessages } from "./model/reducer";

const message = (sequence: number): ChannelConversationMessage => ({
  id: `message-${sequence}`,
  sequence,
  timestamp: "2026-10-03T20:00:00.000Z",
  sender: { type: "user" },
  content: `Message ${sequence}`,
});
const snapshot: ChannelState = {
  channel: {
    id: "channel",
    name: "Planning",
    model: { provider: "codex", name: "gpt-5.5" },
    tasks: [],
    latestSequence: 101,
    seenThrough: 0,
    completedSequence: null,
    requestSequence: null,
    updatedAt: "2026-10-03T20:00:00.000Z",
  },
  revision: 101,
  lead: channelLead("channel"),
  members: [],
  messages: [message(101)],
  threads: [],
  artifacts: [],
  routines: [],
  bookmarks: [],
};

test.each([undefined, 0])(
  "arrival uses the authoritative snapshot, with cursor %s",
  async (revision) => {
    const stream = openStream(
      revision === undefined
        ? undefined
        : {
            ...snapshot,
            channel: { ...snapshot.channel, latestSequence: 0 },
            revision,
            messages: [],
            arrival: { id: 1, unreadAfter: null },
          },
    );
    const acknowledged = {
      ...snapshot.channel,
      latestSequence: 102,
      seenThrough: 102,
      revision: 102,
      inbox: [],
      group: null,
    };
    stream.client.setQueryData(channelQueries.list.queryKey, {
      channels: [acknowledged],
      members: [],
    });
    const connection = await stream.nextConnection();
    expect(connection.url).toBe(
      `/api/v1/channels/channel${revision === undefined ? "" : "?after=0"}`,
    );
    connection.send({ type: "snapshot", state: snapshot });
    await stream.waitFor((view) => view?.revision === 101);
    expect(stream.view()!.arrival.unreadAfter).toBe(0);
    expect(stream.client.getQueryData(channelQueries.list.queryKey)?.channels).toEqual([
      acknowledged,
    ]);
  },
);

test("replayed reads establish arrival only at the resumption and retain paging and optimism", async () => {
  const arrival = { id: 1, unreadAfter: 0 };
  const stream = openStream({ ...snapshot, arrival });
  const connection = await stream.nextConnection();
  connection.send({ type: "message", revision: 102, message: message(102) });
  await stream.waitFor((view) => view?.revision === 102);
  stream.client.setQueryData<ChannelQueryData>(stream.key, (view) => ({
    ...view!,
    messages: mergeChannelMessages(view!.messages, [message(1)]),
  }));
  await channelMutations.post().onMutate!(
    { channelId: snapshot.channel.id, id: "optimistic", content: "Still sending" },
    { client: stream.client, meta: undefined },
  );
  connection.send({ type: "read", revision: 103, seenThrough: 102 });
  await stream.waitFor((view) => view?.revision === 103);
  expect(stream.view()!.arrival).toEqual(arrival);
  connection.send({ type: "resumed" });
  await stream.waitFor((view) => view?.arrival.id !== arrival.id);
  expect(stream.view()!.arrival.unreadAfter).toBeNull();
  expect(stream.view()!.messages.map(({ id }) => id)).toEqual([
    "message-1",
    "message-101",
    "message-102",
    "optimistic",
  ]);
});

test("deletion before bootstrap completes the subscription", async () => {
  const stream = openStream();
  const connection = await stream.nextConnection();
  connection.send({ type: "deleted", channelId: snapshot.channel.id });
  await stream.finished;
  expect(stream.view()).toBeNull();
});

test("unexpected EOF reconnects from the last applied revision", async () => {
  const stream = openStream();
  const first = await stream.nextConnection();
  first.send({ type: "snapshot", state: snapshot });
  first.send({ type: "message", revision: 102, message: message(102) });
  await stream.waitFor((view) => view?.revision === 102);
  first.end();
  const retried = await stream.nextConnection();
  expect(retried.url).toBe("/api/v1/channels/channel?after=102");
});

test("thread-only posts do not optimistically enter the main transcript", async () => {
  const stream = openStream({ ...snapshot, arrival: { id: 1, unreadAfter: null } });

  const pending = await channelMutations.post().onMutate!(
    {
      channelId: snapshot.channel.id,
      id: "thread-only",
      content: "A private thread reply.",
      threadRootSequence: 1,
    },
    { client: stream.client, meta: undefined },
  );

  expect(pending).toBeUndefined();
  expect(stream.view()?.messages).toEqual(snapshot.messages);
});

test("thread queries follow thread replies, reads, and reactions from the Channel stream", async () => {
  const stream = openStream();
  const root = message(1);
  const firstReply = { ...message(2), threadRootSequence: root.sequence };
  const key = channelQueries.thread("channel", root.sequence).queryKey;
  const thread: ChannelThreadQueryData = {
    revision: 101,
    root,
    replies: [firstReply],
    thread: {
      rootSequence: root.sequence,
      replyCount: 1,
      latestSequence: firstReply.sequence,
      seenThrough: root.sequence,
    },
  };
  stream.client.setQueryData(key, thread);
  const connection = await stream.nextConnection();
  connection.send({ type: "snapshot", state: snapshot });
  await stream.waitFor((view) => view?.revision === 101);

  const secondReply = {
    ...message(102),
    sender: { type: "agent" as const, agentId: "reviewer" },
    threadRootSequence: root.sequence,
  };
  connection.send({
    type: "thread_message",
    revision: 102,
    message: secondReply,
    thread: {
      rootSequence: root.sequence,
      replyCount: 2,
      latestSequence: secondReply.sequence,
      seenThrough: root.sequence,
    },
  });
  await stream.waitFor((view) => view?.revision === 102);
  expect(stream.client.getQueryData<ChannelThreadQueryData>(key)?.replies).toEqual([
    firstReply,
    secondReply,
  ]);
  expect(stream.client.getQueryData<ChannelThreadQueryData>(key)?.thread.replyCount).toBe(2);

  connection.send({
    type: "thread_read",
    revision: 103,
    rootSequence: root.sequence,
    seenThrough: secondReply.sequence,
  });
  await stream.waitFor((view) => view?.revision === 103);
  expect(stream.client.getQueryData<ChannelThreadQueryData>(key)?.thread.seenThrough).toBe(102);

  connection.send({
    type: "reaction",
    revision: 104,
    sequence: secondReply.sequence,
    agentId: "reviewer",
    reaction: "love",
  });
  await stream.waitFor((view) => view?.revision === 104);
  expect(stream.client.getQueryData<ChannelThreadQueryData>(key)?.replies[1]?.reactions).toEqual([
    { agentId: "reviewer", reaction: "love" },
  ]);

  const crossPost = {
    ...message(103),
    threadRootSequence: root.sequence,
    alsoPostToChannel: true as const,
  };
  connection.send({
    type: "message",
    revision: 105,
    message: crossPost,
    thread: {
      rootSequence: root.sequence,
      replyCount: 3,
      latestSequence: crossPost.sequence,
      seenThrough: secondReply.sequence,
    },
  });
  await stream.waitFor((view) => view?.revision === 105);
  expect(stream.client.getQueryData<ChannelThreadQueryData>(key)?.replies.at(-1)).toEqual(
    crossPost,
  );
});

test("a reply racing the first thread fetch cannot be overwritten by its stale snapshot", async () => {
  const stream = openStream();
  const root = message(1);
  const rootSequence = root.sequence;
  const options = channelQueries.thread("channel", rootSequence);
  const connection = await stream.nextConnection();
  connection.send({ type: "snapshot", state: snapshot });
  await stream.waitFor((view) => view?.revision === 101);

  const reply = { ...message(102), threadRootSequence: rootSequence };
  const thread = {
    rootSequence,
    replyCount: 1,
    latestSequence: reply.sequence,
    seenThrough: rootSequence,
  };
  const first = Promise.withResolvers<ChannelThreadQueryData>();
  const started = Promise.withResolvers<AbortSignal>();
  const loaded = Promise.withResolvers<ChannelThreadQueryData>();
  let attempts = 0;
  const observer = new QueryObserver(stream.client, {
    ...options,
    queryFn: ({ signal }) => {
      if (++attempts === 1) {
        started.resolve(signal);
        return first.promise;
      }
      return Promise.resolve({ revision: 102, root, replies: [reply], thread });
    },
  });
  const unsubscribe = observer.subscribe(({ data }) => {
    if (data?.revision === 102) loaded.resolve(data);
  });
  onTestFinished(unsubscribe);
  const signal = await started.promise;

  connection.send({
    type: "thread_message",
    revision: 102,
    message: reply,
    thread,
  });
  await stream.waitFor((view) => view?.revision === 102);
  expect(signal.aborted).toBe(true);
  first.resolve({
    revision: 101,
    root,
    replies: [],
    thread: { ...thread, replyCount: 0, latestSequence: rootSequence },
  });

  expect((await loaded.promise).replies).toEqual([reply]);
  expect(stream.client.getQueryData<ChannelThreadQueryData>(options.queryKey)?.replies).toEqual([
    reply,
  ]);
});

type Connection = {
  url: string;
  send(event: ChannelSubscriptionEvent): void;
  end(): void;
};

function openStream(cached?: ChannelQueryData) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const options = { ...channelQueries.detail(snapshot.channel.id), retryDelay: 0 };
  const key = options.queryKey;
  if (cached) client.setQueryData(key, cached);
  let connected = Promise.withResolvers<Connection>();
  const respond = Object.assign(
    async (
      input: Parameters<typeof globalThis.fetch>[0],
      init?: Parameters<typeof globalThis.fetch>[1],
    ) => {
      const signal = init!.signal!;
      let controller: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
        },
      });
      signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
      const connection = {
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        send(event: ChannelSubscriptionEvent) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        },
        end() {
          controller.close();
        },
      };
      connected.resolve(connection);
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    },
    globalThis.fetch,
  );
  const fetch = spyOn(globalThis, "fetch").mockImplementation(respond);
  const finished = client.query(options);
  void finished.catch(() => {}); // Other cases deliberately cancel their open stream during cleanup.
  onTestFinished(() => {
    client.clear();
    fetch.mockRestore();
  });
  const view = () => client.getQueryData<ChannelQueryData | null>(key);
  return {
    client,
    key,
    finished,
    view,
    nextConnection: async () => {
      const connection = await connected.promise;
      connected = Promise.withResolvers<Connection>();
      return connection;
    },
    waitFor: (ready: (view: ChannelQueryData | null | undefined) => boolean): Promise<void> => {
      if (ready(view())) return Promise.resolve();
      return new Promise((resolve) => {
        const stop = client.getQueryCache().subscribe(() => {
          if (!ready(view())) return;
          stop();
          resolve();
        });
      });
    },
  };
}
