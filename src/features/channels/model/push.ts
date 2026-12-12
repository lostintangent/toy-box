import {
  agentHandleFromName,
  channelStatus,
  isChannelSystemMessage,
  type Channel,
  type ChannelAgent,
  type ChannelCatalogEntry,
  type ChannelMessage,
  type ChannelState,
} from ".";
import type { AgentAvatar } from "./agent";
import type { NotificationEvent } from "@push/model";
import { notificationCompletionBody, notificationRequestBody } from "./notificationText";
export type ChannelNotificationKind = "request" | "completion";
export type ChannelActivityState = {
  workingAgents: { id: string; name: string; avatar?: AgentAvatar }[];
  tasksDone: number;
  tasksTotal: number;
  waitingRequestSequence?: number;
  ending?: "completed" | "channelDeleted" | "tasksRemoved";
};

/** Matches ChannelKit: direct-root progress, intrinsic lead first, and running agents. */
export function channelActivityState(
  state: Pick<ChannelState, "lead" | "members"> & {
    channel: Pick<Channel, "tasks" | "requestSequence">;
  },
  running: (agentId: string) => boolean,
): ChannelActivityState {
  const tasksTotal = state.channel.tasks.length;
  const tasksDone = state.channel.tasks.filter((task) => task.status === "done").length;
  return {
    workingAgents: [state.lead, ...state.members]
      .filter((agent) => running(agent.id))
      .map(({ id, name, avatar }) => ({ id, name, ...(avatar ? { avatar } : {}) })),
    tasksDone,
    tasksTotal,
    ...(state.channel.requestSequence === null
      ? {}
      : { waitingRequestSequence: state.channel.requestSequence }),
    ...(tasksTotal === 0 || tasksDone === tasksTotal
      ? { ending: tasksTotal === 0 ? "tasksRemoved" : "completed" }
      : {}),
  };
}

export function channelNotification(
  kind: ChannelNotificationKind,
  channel: Channel,
  message: ChannelMessage,
  agents: readonly ChannelAgent[],
): NotificationEvent {
  let body: string;
  if (kind === "completion") body = notificationCompletionBody(channel.tasks);
  else {
    if (isChannelSystemMessage(message))
      throw new Error("A request alert needs a conversation message.");
    body = notificationRequestBody(message, agents);
  }
  const sender = message.sender;
  const requester =
    sender.type === "agent" ? agents.find((agent) => agent.id === sender.agentId) : undefined;
  return {
    type: "notification",
    key: `${channel.id}:${kind}`,
    title: channel.name,
    body,
    category: kind,
    threadID: channel.id,
    data: {
      kind,
      channelID: channel.id,
      sequence: message.sequence,
      ...(kind === "request" && requester ? { handle: agentHandleFromName(requester.name) } : {}),
      ...(kind === "request" && message.replies ? { replies: message.replies } : {}),
    },
  };
}

/** Archiving a Channel takes it out of the user's way, so its requests neither count nor notify. */
export function channelBadgeCount(
  channels: readonly (Omit<Channel, "tasks"> & Pick<ChannelCatalogEntry, "group">)[],
): number {
  return channels.filter(
    (channel) => channel.group !== "archived" && channelStatus(channel) === "waiting",
  ).length;
}

export function channelActivityContent(
  state: ChannelActivityState,
  timestamp: number,
  byteLimit: number,
) {
  let content = { ...state, updatedAt: timestamp };
  if (Buffer.byteLength(JSON.stringify(content)) > byteLimit)
    content = {
      ...content,
      workingAgents: state.workingAgents.map(({ id, name }) => ({ id, name })),
    };
  return content;
}

export function channelNotificationIsCurrent(
  channel: (Channel & Pick<ChannelCatalogEntry, "group">) | null,
  kind: ChannelNotificationKind,
  sequence: number,
): boolean {
  return (
    channel !== null &&
    channel.group !== "archived" &&
    sequence > channel.seenThrough &&
    (kind === "request" ? channel.requestSequence : channel.completedSequence) === sequence
  );
}
