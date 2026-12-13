import type { Automation } from "@automations/model";
import { inboxStatus, type ChannelCatalogEntry } from "@channels/model";
import { sessionFile } from "@files/model";
import { createEditorPane } from "@files/model/panes";
import { sessionAttention, type SessionsActivity } from "@sessions/model/activity";
import { createSessionPane } from "@sessions/model/panes";
import { reducedQuery } from "@/shared/query";
import type { InboxEntry } from "./model";
import { listInboxEntries } from "./server/functions";

export const inboxQueries = {
  // Deleted sessions reduce into the list. Change hints refresh it instead.
  list: reducedQuery({
    queryKey: ["inbox", "list"],
    fetch: ({ signal }) => listInboxEntries({ signal }),
    reduce: (entries: InboxEntry[], { sessionId }: { sessionId: string }) => {
      const remaining = entries.filter(({ id }) => id !== sessionId);
      return remaining.length === entries.length ? entries : remaining;
    },
  }),
};

/** A task, or an automation's latest run. Running only orders work; the rest asks for you. */
export type InboxWork = {
  id: string;
  createdAt: string;
  status?: "running" | "waiting" | "unread";
} & ({ entry: InboxEntry } | { automation: Automation });

/** What came back to you, as the Inbox lists it: channels with messages for you, those that need
 *  you first, and every task and each automation run that needs you, waiting, then running, then
 *  newest started. The selected channel and the linked work stay listed until you move on. */
export function listInbox({
  channels,
  entries,
  runs,
  activities,
  admitted,
  selected,
  linked,
}: {
  channels: readonly ChannelCatalogEntry[];
  entries: readonly InboxEntry[];
  /** Automations that have run, each with when its latest run started. */
  runs: readonly { automation: Automation; createdAt: string }[];
  activities: SessionsActivity;
  /** Tasks whose Worker is admitted, which run before their session starts. */
  admitted: readonly string[];
  /** The id of the channel whose tab is selected. */
  selected?: string;
  /** The id of the pane the Inbox links. */
  linked?: string;
}) {
  const listedChannels = channels
    .flatMap((channel) => {
      if (channel.group === "archived") return [];
      const status = inboxStatus(channel.inbox);
      return status || channel.id === selected ? [{ channel, status } as const] : [];
    })
    .sort((a, b) => Number(b.status === "waiting") - Number(a.status === "waiting"));
  const work: InboxWork[] = [
    ...entries.map((entry): InboxWork => {
      // A task runs from its Worker's admission until it waits for you or finishes.
      const status = activities[entry.id]?.status;
      const running = (admitted.includes(entry.id) || status === "running") && status !== "waiting";
      return {
        id: entry.id,
        createdAt: entry.createdAt,
        entry,
        status: running ? "running" : sessionAttention(status, false),
      };
    }),
    ...runs.flatMap(({ automation, createdAt }): InboxWork[] => {
      const status = sessionAttention(activities[automation.id]?.status, false);
      const listed = status || createSessionPane(automation.id).id === linked;
      return listed ? [{ id: automation.id, createdAt, automation, status }] : [];
    }),
  ];
  const rank = ({ status }: InboxWork) => (status === "waiting" ? 0 : status === "running" ? 1 : 2);
  work.sort(
    (left, right) => rank(left) - rank(right) || right.createdAt.localeCompare(left.createdAt),
  );
  return { channels: listedChannels, work };
}

/** How many listed things wait for you or are unread, and the strongest of them. Counting the
 *  pane's own list keeps the dot and the pane in agreement. */
export function inboxAttention({ channels, work }: ReturnType<typeof listInbox>) {
  const statuses = [...channels, ...work].flatMap(({ status }) =>
    status === "waiting" || status === "unread" ? [status] : [],
  );
  return {
    status: statuses.includes("waiting") ? "waiting" : statuses.at(0),
    count: statuses.length,
  };
}

/** The pane a work item opens: an artifact result's editor, or else the task's or run's session. */
export function createInboxWorkPane(work: InboxWork) {
  if (!("entry" in work) || work.entry.kind !== "result" || !work.entry.artifact)
    return createSessionPane(work.id, true);
  const pane = createEditorPane(sessionFile(work.id, work.entry.artifact));
  return { ...pane, title: work.entry.message };
}
