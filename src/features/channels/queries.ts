import {
  experimental_streamedQuery as streamedQuery,
  queryOptions,
  type QueryClient,
  type QueryFilters,
} from "@tanstack/react-query";
import {
  channelUnreadAfter,
  isChannelSystemMessage,
  type ChannelConversationMessage,
  type ChannelEvent,
  type ChannelSubscriptionEvent,
  type ChannelState,
  type ChannelMessage,
  type ChannelThread,
} from "./model";
import {
  reduceChannelConversationReaction,
  reduceChannelState,
  upsertChannelMessage,
} from "./model/reducer";
import { getChannelThread, listChannels } from "@channels/server/functions";
import { reducedQuery } from "@/shared/query";
import { EventStreamError } from "@/shared/sse";
import { reduceChannelCatalog } from "./model/catalog";
import { streamChannel } from "./stream";

/** Browser arrival is distinct from cached content and from later live updates. It's captured
 *  after each connection's snapshot or post-replay `resumed`, so replayed reads land first and
 *  paging, optimistic posts, and live events never pass for arrivals. */
export type ChannelQueryData = ChannelState & {
  arrival: { id: number; unreadAfter: number | null };
};

export type ChannelThreadQueryData = {
  revision: number;
  root: ChannelConversationMessage;
  replies: ChannelConversationMessage[];
  thread: ChannelThread;
};

export const channelQueries = {
  list: reducedQuery({
    queryKey: ["channels", "list"],
    fetch: ({ signal }) => listChannels({ signal }),
    reduce: reduceChannelCatalog,
  }),
  detail: (channelId: string) =>
    queryOptions({
      queryKey: ["channels", "detail", channelId] as const,
      queryFn: streamedQuery<ChannelSubscriptionEvent, ChannelQueryData | null>({
        initialValue: null,
        refetchMode: "append",
        streamFn: ({ client, queryKey, signal }) => {
          const after = client.getQueryData<ChannelQueryData | null>(queryKey)?.revision;
          return streamChannelWithThreadUpdates(channelId, signal, after, client);
        },
        reducer: (previous, event) => {
          if (event.type === "deleted") return null;
          const state = reduceChannelState(previous!, event);
          const arrived = event.type === "snapshot" || event.type === "resumed";
          return {
            ...state,
            arrival: arrived
              ? {
                  id: (previous?.arrival.id ?? 0) + 1,
                  unreadAfter: channelUnreadAfter(state.channel),
                }
              : previous!.arrival,
          };
        },
      }),
      staleTime: 0,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      retry: (_count, error) =>
        !(error instanceof EventStreamError && error.status < 500 && error.status !== 429),
      retryDelay: 1_000,
    }),
  messagesBefore: (channelId: string, beforeSequence: number) =>
    queryOptions({
      queryKey: ["channels", "detail", channelId, "before", beforeSequence] as const,
      queryFn: async ({ signal }) => {
        const response = await fetch(
          `/api/v1/channels/${encodeURIComponent(channelId)}/messages?before=${beforeSequence}`,
          { signal },
        );
        if (!response.ok) throw new Error("Unable to load Channel history.");
        return response.json() as Promise<{ revision: number; messages: ChannelMessage[] }>;
      },
      staleTime: 0,
      gcTime: 0,
    }),
  thread: (channelId: string, rootSequence: number) =>
    queryOptions({
      queryKey: ["channels", "thread", channelId, rootSequence] as const,
      queryFn: ({ signal }): Promise<ChannelThreadQueryData> =>
        getChannelThread({ data: { channelId, rootSequence }, signal }),
      staleTime: 0,
    }),
};

async function* streamChannelWithThreadUpdates(
  channelId: string,
  signal: AbortSignal,
  after: number | undefined,
  client: QueryClient,
) {
  const threads = { queryKey: ["channels", "thread", channelId] };
  for await (const event of streamChannel(channelId, signal, after)) {
    if (event.type === "snapshot") {
      if (after !== undefined) void refreshThreadQueries(client, threads);
    } else if (event.type !== "resumed" && event.type !== "deleted") {
      const rootSequence =
        event.type === "thread_read"
          ? event.rootSequence
          : event.type === "message" || event.type === "thread_message"
            ? event.thread?.rootSequence
            : undefined;
      const affected =
        rootSequence !== undefined
          ? { queryKey: channelQueries.thread(channelId, rootSequence).queryKey, exact: true }
          : event.type === "reaction"
            ? threads
            : undefined;
      if (affected) {
        for (const { queryKey, state } of client.getQueryCache().findAll(affected)) {
          if (state.fetchStatus === "fetching") {
            void refreshThreadQueries(client, { queryKey, exact: true });
          }
        }
        client.setQueriesData<ChannelThreadQueryData>(affected, (previous) =>
          previous ? reduceChannelThreadQuery(previous, event) : previous,
        );
      }
    }
    yield event;
  }
}

async function refreshThreadQueries(client: QueryClient, filters: QueryFilters) {
  // Invalidation alone reuses an in-flight first fetch that may predate the event.
  await client.cancelQueries(filters);
  await client.invalidateQueries(filters);
}

function reduceChannelThreadQuery(
  previous: ChannelThreadQueryData,
  event: ChannelEvent,
): ChannelThreadQueryData {
  if (previous.revision >= event.revision) return previous;
  if (
    (event.type === "message" || event.type === "thread_message") &&
    event.thread &&
    !isChannelSystemMessage(event.message)
  ) {
    if (event.thread.rootSequence !== previous.thread.rootSequence) return previous;
    return {
      ...previous,
      revision: event.revision,
      thread: event.thread,
      replies: upsertChannelMessage(previous.replies, event.message),
    };
  }
  if (event.type === "thread_read") {
    if (event.rootSequence !== previous.thread.rootSequence) return previous;
    return {
      ...previous,
      revision: event.revision,
      thread: { ...previous.thread, seenThrough: event.seenThrough },
    };
  }
  if (event.type === "reaction") {
    const root = reduceChannelConversationReaction(previous.root, event);
    const replies = previous.replies.map((message) =>
      reduceChannelConversationReaction(message, event),
    );
    if (
      root === previous.root &&
      replies.every((message, index) => message === previous.replies[index])
    ) {
      return previous;
    }
    return { ...previous, revision: event.revision, root, replies };
  }
  return previous;
}
