import {
  channelAudienceLabel,
  isChannelSystemMessage,
  isForUser,
  resolveChannelAudience,
  withoutLeadingMentions,
  type ChannelAgent,
  type ChannelConversationMessage,
  type ChannelMessage,
  type ChannelSystemMessage,
} from "@channels/model";

// Consecutive messages from one agent within this window share a header.
const RUN_WINDOW_MS = 10 * 60 * 1000;

/**
 * Which messages the transcript shows: all of them, or only the user's own messages, the agent
 * messages for them, and those they bookmarked, which leaves out coordination between agents and
 * system changes.
 */
export type TranscriptView = "all" | "yours";

type TranscriptRowContent =
  | { type: "user"; message: ChannelConversationMessage }
  | { type: "agent"; agentId: string; entries: AgentRunEntry[] }
  | { type: "system"; messages: ChannelSystemMessage[] };

/** One transcript row: a user's message, one agent's run, or merged system messages. */
export type TranscriptRow = TranscriptRowContent & {
  /** The first message's ID, which the row keeps as later messages join it. */
  key: string;
  /** Precedes a row that begins a day, the messages unread on arrival, or both at once. */
  divider?: { day?: Date; unread: boolean };
};

/** One message in an agent's run, as its header and body present it. */
export type AgentRunEntry = {
  message: ChannelConversationMessage;
  /** The content without the mentions it opens with, which the addressee names instead. */
  body: string;
  /** The run's first message names its author. */
  startsRun: boolean;
  /** Who the message wakes; absent when it wakes no one. */
  addressee?: string;
  request?: ChannelRequestState;
  /** After a run's first message, a header appears only to say something new. */
  showHeader: boolean;
  /** Coordination between agents recedes; messages for the user and requests stay whole. */
  collapsible: boolean;
};

/** A question the lead flagged stays pending until a later user message acknowledges it. */
export type ChannelRequestState = "pending" | "acknowledged";

type RowContext = {
  lead: ChannelAgent;
  members: readonly ChannelAgent[];
  bookmarks: readonly number[];
  latestUserSequence: number;
};

type RowOptions = {
  lead: ChannelAgent;
  members: readonly ChannelAgent[];
  bookmarks?: readonly number[];
  /** Where unread messages began on arrival; null or undefined marks none. */
  unreadAfter?: number | null;
  view?: TranscriptView;
  /** The user's latest main-transcript message, which acknowledges every earlier request; the
   *  messages' own when absent, since a thread's replies never acknowledge one. */
  userPostedThrough?: number;
};

/**
 * The transcript's rows. A user message stands alone, one agent's consecutive messages form a run,
 * and joins merge, as do one actor's member removals or artifact changes. Rows never span a day or
 * the start of unread messages, so dividers always fall between rows. Rows form from the messages
 * the view shows, so runs and dividers follow what the reader sees.
 */
export function transcriptRows(
  messages: readonly ChannelMessage[],
  {
    lead,
    members,
    bookmarks = [],
    unreadAfter,
    view = "all",
    userPostedThrough = channelUserPostedThrough(messages),
  }: RowOptions,
): TranscriptRow[] {
  const context: RowContext = {
    lead,
    members,
    bookmarks,
    latestUserSequence: userPostedThrough,
  };
  const rows: TranscriptRow[] = [];
  let previous: ChannelMessage | undefined;
  for (const message of messages) {
    if (!isInView(message, view, context)) continue;
    const divider = dividerBetween(previous, message, unreadAfter);
    const row = rows.at(-1);
    if (!row || divider || !extendRow(row, message, context)) {
      rows.push({ ...startRow(message, context), key: message.id, divider });
    }
    previous = message;
  }
  return rows;
}

/**
 * A thread's rows: its root, then its replies, formed apart so a reply never joins the root's run.
 * The first reply's divider measures from the root, so it can begin the day or the unread replies.
 */
export function threadRows(
  root: ChannelConversationMessage,
  replies: readonly ChannelConversationMessage[],
  options: Omit<RowOptions, "view">,
): TranscriptRow[] {
  const rows = [
    ...transcriptRows([root], { ...options, unreadAfter: undefined }),
    ...transcriptRows(replies, options),
  ];
  const [first] = replies;
  if (first) rows[1]!.divider = dividerBetween(root, first, options.unreadAfter);
  return rows;
}

/** The sequence of the latest user message among these, or zero. */
export function channelUserPostedThrough(messages: readonly ChannelMessage[]): number {
  return messages.reduce(
    (latest, { sender, sequence }) =>
      sender.type === "user" ? Math.max(latest, sequence) : latest,
    0,
  );
}

/** The index of the row showing a user's or agent's message, or -1 when it isn't shown. */
export function messageRowIndex(rows: readonly TranscriptRow[], sequence: number): number {
  return rows.findIndex((row) =>
    row.type === "user"
      ? row.message.sequence === sequence
      : row.type === "agent" && row.entries.some(({ message }) => message.sequence === sequence),
  );
}

/** "Today", "Yesterday", or the full day, adding the year only when it isn't the current one. */
export function transcriptDayLabel(date: Date, now: Date): string {
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

/** The first message, and each that begins a day or the unread messages, starts a new division. */
function dividerBetween(
  previous: ChannelMessage | undefined,
  message: ChannelMessage,
  unreadAfter: number | null | undefined,
): TranscriptRow["divider"] {
  const startsDay = !previous || !isSameDay(previous.timestamp, message.timestamp);
  const unread =
    previous !== undefined &&
    typeof unreadAfter === "number" &&
    previous.sequence <= unreadAfter &&
    message.sequence > unreadAfter;
  if (!startsDay && !unread) return undefined;
  return { day: startsDay ? new Date(message.timestamp) : undefined, unread };
}

function startRow(message: ChannelMessage, context: RowContext): TranscriptRowContent {
  if (isChannelSystemMessage(message)) return { type: "system", messages: [message] };
  const { sender } = message;
  return sender.type === "agent"
    ? { type: "agent", agentId: sender.agentId, entries: [agentRunEntry(message, context)] }
    : { type: "user", message };
}

/** Adds the message to the row it continues: the same agent's run, or matching system messages. */
function extendRow(row: TranscriptRow, message: ChannelMessage, context: RowContext): boolean {
  if (row.type === "system" && isChannelSystemMessage(message)) {
    const group = systemMessageGroup(message);
    if (group === undefined || group !== systemMessageGroup(row.messages[0]!)) return false;
    row.messages.push(message);
    return true;
  }
  if (row.type !== "agent" || isChannelSystemMessage(message)) return false;
  if (message.sender.type !== "agent" || message.sender.agentId !== row.agentId) return false;
  const last = row.entries.at(-1)!;
  const gap = Date.parse(message.timestamp) - Date.parse(last.message.timestamp);
  if (gap > RUN_WINDOW_MS) return false;
  row.entries.push(agentRunEntry(message, context, last));
  return true;
}

/** Your messages are the user's own, those for them, and those they bookmarked; system changes
 *  stay in the full view. */
function isInView(message: ChannelMessage, view: TranscriptView, context: RowContext): boolean {
  if (view === "all") return true;
  if (isChannelSystemMessage(message)) return false;
  return (
    message.sender.type === "user" ||
    context.bookmarks.includes(message.sequence) ||
    isForUser(message, context.lead)
  );
}

function agentRunEntry(
  message: ChannelConversationMessage,
  context: RowContext,
  previous?: AgentRunEntry,
): AgentRunEntry {
  const { lead, members, latestUserSequence } = context;
  const addressee = addresseeOf(message, context);
  const request: ChannelRequestState | undefined = message.request
    ? message.sequence > latestUserSequence
      ? "pending"
      : "acknowledged"
    : undefined;
  return {
    message,
    body: withoutLeadingMentions(message.content, [lead, ...members]),
    addressee,
    request,
    startsRun: !previous,
    showHeader: !previous || addressee !== previous.addressee || request !== undefined,
    collapsible: !isForUser(message, lead),
  };
}

/** Who an agent's message wakes, by name, or none. */
function addresseeOf(
  { content, sender }: ChannelConversationMessage,
  { lead, members }: RowContext,
): string | undefined {
  const audience = resolveChannelAudience({ content, sender, lead, members });
  // Everyone but the sender reads as "Everyone".
  return audience.length > 0 ? channelAudienceLabel(audience, members.length) : undefined;
}

/** Joins merge, as do one actor's member removals or artifact changes; others stand alone. */
function systemMessageGroup({ content }: ChannelSystemMessage): string | undefined {
  if (content.type === "member_joined") return content.type;
  if (content.type === "member_left" || "artifact" in content) {
    const { actor } = content;
    return `${content.type}:${actor.type === "agent" ? actor.agentId : actor.type}`;
  }
  return undefined;
}

function isSameDay(left: string, right: string): boolean {
  return new Date(left).toDateString() === new Date(right).toDateString();
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}
