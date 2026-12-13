import { useSuspenseQuery } from "@tanstack/react-query";
import { useAutomations } from "@automations/useAutomations";
import { channelQueries } from "@channels/queries";
import { sessionQueries } from "@sessions/queries";
import { useSessionsActivity } from "@sessions/useSessionActivity";
import type { Worker } from "@workers/model";
import { workerQueries } from "@workers/queries";
import { inboxAttention, inboxQueries, listInbox } from "./queries";

/** What came back to you, as the Inbox pane lists it. */
export function useInbox(focus: Pick<Parameters<typeof listInbox>[0], "selected" | "linked"> = {}) {
  const { data: channels } = useSuspenseQuery({
    ...channelQueries.list,
    select: (catalog) => catalog.channels,
  });
  const automations = useAutomations();
  const { data: entries } = useSuspenseQuery(inboxQueries.list);
  const { data: admitted } = useSuspenseQuery({ ...workerQueries.active, select: selectTaskIds });
  // Every run recreates its automation's session, so the session's creation is the run's start.
  const { data: runs } = useSuspenseQuery({
    ...sessionQueries.catalog,
    select: ({ sessions }) =>
      automations.flatMap((automation) => {
        const session = sessions.find(({ id }) => id === automation.id);
        return session ? [{ automation, createdAt: session.createdAt.toISOString() }] : [];
      }),
  });
  return useSessionsActivity((activities) =>
    listInbox({ channels, entries, runs, activities, admitted, ...focus }),
  );
}

/** What the Inbox asks of you, counted from the list the pane shows. */
export function useInboxAttention() {
  return inboxAttention(useInbox());
}

function selectTaskIds(workers: Worker[]): string[] {
  return workers.flatMap((worker) => (worker.type === "inbox" ? [worker.sessionId] : []));
}
