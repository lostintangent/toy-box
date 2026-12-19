import { z } from "zod";
import {
  machineFile,
  sessionFileFromPath,
  workspaceFileId,
  workspaceFileSchema,
} from "@files/model";
import { modelConfigurationSchema, type ModelConfiguration } from "@providers/model";
import {
  acceptsType,
  attachmentsSchema,
  type AttachmentReference,
} from "@/shared/attachments/model";
import { cronSchema } from "@/shared/cron";
import { entityGroupSchema, type EntityGroup } from "@/shared/entityGroup";
import { createPane } from "@workspace/model/panes";
import { previewSchema, type Preview } from "@/shared/preview";
import { hasChanges } from "./changes";
import type { ChannelTask } from "./tasks";
import {
  agentAvatarSchema,
  agentHandleFromName,
  agentNameSchema,
  agentRoleSchema,
  CHANNEL_LEAD_PROFILE,
  channelActorSchema,
  extractAgentMentionHandles,
  type AgentAvatar,
  type ChannelActor,
} from "./agent";

export * from "./agent";
export * from "./tasks";

export const durableIdSchema = z.string().trim().min(1).max(255);
const channelNameSchema = z.string().trim().min(1).max(100);
const channelPurposeSchema = z.string().trim().min(1).max(12_000);
export const channelPathSchema = z.string().trim().min(1).max(4_096);
const channelDirectorySchema = channelPathSchema.startsWith(
  "/",
  "Use an absolute working directory.",
);
const channelMessageTextSchema = z.string().trim().max(12_000);
/** Agents' messages, which leave durable long-form work to shared artifacts. */
export const conciseChannelMessageSchema = channelMessageTextSchema
  .min(1)
  .max(
    3_000,
    "Channel messages must be at most 3,000 characters. Put durable long-form work in a shared artifact and send a concise summary. Do not split a document across messages.",
  );
export const channelRepliesSchema = z.array(z.string().trim().min(1).max(80)).min(2).max(4);
export const channelReactionKindSchema = z.enum(["done", "agree", "celebrate", "love", "laugh"]);

const channelReactionSchema = z
  .object({
    agentId: durableIdSchema,
    reaction: channelReactionKindSchema,
  })
  .strict();

export type Channel = {
  id: string;
  name: string;
  avatar?: ChannelAvatar;
  purpose?: string;
  directory?: string;
  model: ModelConfiguration;
  tasks: ChannelTask[];
  preview?: Preview;
  latestSequence: number;
  seenThrough: number;
  /** Transcript-derived: reading acknowledges completed tasks; user replies acknowledge requests. */
  completedSequence: number | null;
  requestSequence: number | null;
  updatedAt: string;
};

/** What a Channel's inbox asks of you: a reply while it holds a request, and otherwise a read while
 *  it holds anything. Agents talking among themselves never reach it. */
export function inboxStatus(inbox: ChannelCatalogEntry["inbox"]) {
  if (inbox.some(({ request }) => request)) return "waiting";
  return inbox.length > 0 ? "unread" : undefined;
}

/** What a Channel holds for you. Its inbox decides, so an entry that changes before its inbox can't
 *  flash another status, and a finished task list ranks between a request and news. */
export function channelStatus(
  channel: Pick<ChannelCatalogEntry, "completedSequence" | "seenThrough" | "inbox">,
): "waiting" | "finished" | "unread" | null {
  const status = inboxStatus(channel.inbox);
  if (status === "waiting") return status;
  if ((channel.completedSequence ?? 0) > channel.seenThrough) return "finished";
  return status ?? null;
}

/** A suggested reply answers its request directly only when it's the one open request, since a post
 *  settles every open request, including any the person hasn't seen. */
export function answersRequest(messages: readonly Pick<ChannelConversationMessage, "request">[]) {
  return messages.filter(({ request }) => request).length === 1;
}

/** What a Channel asks of you: a request stays while it's open, and completion and unread
 *  messages clear once it is. */
export function channelAttention(channel: Parameters<typeof channelStatus>[0], isOpen: boolean) {
  const status = channelStatus(channel);
  return status === "waiting" || (status && !isOpen) ? status : undefined;
}

/** A Channel as the catalog publishes it; its revision orders that Channel's catalog changes, and
 *  its inbox comes along, without reactions, so lists can show what's waiting for you. */
export type ChannelCatalogEntry = Omit<Channel, "tasks"> & {
  revision: number;
  /** The lead's open requests and unread messages for the user, oldest first. It changes far less
   *  often than the entry, so after the catalog opens an update carries it only when it changed. */
  inbox: ChannelConversationMessage[];
  group: EntityGroup;
};

/** How many unread messages an inbox holds besides its open requests; the Channel holds the rest. */
export const CHANNEL_INBOX_LIMIT = 5;

/** The catalog as JSON, which its event stream opens with. The browser reads only its channels and
 *  members, since it shares the lead's profile and reads Session activity itself. */
export type ChannelCatalog = {
  channels: ChannelCatalogEntry[];
  members: Pick<ChannelMember, "id" | "channelId" | "name" | "avatar">[];
  lead: typeof CHANNEL_LEAD_PROFILE;
  /** Lead and member IDs whose Sessions are running. */
  working: string[];
};

declare module "@workspace/model/events" {
  interface WorkspaceEvents {
    channels:
      | {
          type: "channel.upserted";
          channel: Omit<ChannelCatalogEntry, "inbox"> & Partial<Pick<ChannelCatalogEntry, "inbox">>;
        }
      | { type: "channel.deleted"; channelId: string }
      | { type: "channel.member.upserted"; member: ChannelCatalog["members"][number] }
      | { type: "channel.member.deleted"; channelId: string; agentId: string };
  }
}

declare module "@workspace/model/panes" {
  interface WorkspacePanes {
    /** One channel's shared conversation. */
    channel: { channelId: string };
  }
}

export const createChannelPane = (channelId: string) =>
  createPane("channel", channelId, { channelId });

/** The catalog identifies teammates; their live details belong to the open Channel. */
export function channelMemberIdentity({
  id,
  channelId,
  name,
  avatar,
}: ChannelMember): ChannelCatalog["members"][number] {
  return { id, channelId, name, ...(avatar ? { avatar } : {}) };
}

export const CHANNEL_STATUS_TEXT_LIMIT = 100;
const channelStatusTextSchema = z.string().trim().min(1).max(CHANNEL_STATUS_TEXT_LIMIT);

const channelStatusTargetSchema = z
  .object({
    lookingAt: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "The message sequence requesting review of a referenced file, artifact, attachment, or URL. Set it only while reviewing.",
      ),
    workingOn: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "The message sequence requesting other substantive work. Omit both targets when no channel message prompted the work.",
      ),
  })
  .strict()
  .refine(({ lookingAt, workingOn }) => lookingAt === undefined || workingOn === undefined, {
    message: "Choose either lookingAt or workingOn.",
  });

const channelAgentStatusSchema = z.discriminatedUnion("state", [
  channelStatusTargetSchema.safeExtend({
    state: z.literal("working"),
    text: channelStatusTextSchema,
  }),
  z
    .object({
      state: z.literal("waiting"),
      text: channelStatusTextSchema,
      /** When to wake if nothing else wakes this agent first. */
      wakeAt: z.iso.datetime().optional(),
      /** The running wake command whose exit wakes this agent. */
      wakeCommand: z.string().min(1).optional(),
    })
    .strict(),
  /** The error the agent's last run ended in. Toy Box sets it, and the next run's end clears it. */
  z.object({ state: z.literal("error"), text: channelStatusTextSchema }).strict(),
]);
export type ChannelAgentStatus = z.output<typeof channelAgentStatusSchema>;

/** Channel-owned configuration and collaboration state stored on its Worker. */
export const channelAgentMetadataSchema = z
  .object({
    role: agentRoleSchema.optional(),
    model: modelConfigurationSchema.optional(),
    avatar: agentAvatarSchema.optional(),
    seenThrough: z.number().int().nonnegative(),
    status: channelAgentStatusSchema.optional(),
    /** The command an agent's wake command is running, kept so a boot can wake it once stopped. */
    wakeCommand: z.string().min(1).optional(),
  })
  .strict();

export const setChannelAgentStatusInputSchema = channelStatusTargetSchema.safeExtend({
  status: channelStatusTextSchema.describe("A very brief description of the work being performed."),
});
export type SetChannelAgentStatusInput = z.output<typeof setChannelAgentStatusInputSchema>;

const channelMemberSchema = channelAgentMetadataSchema
  .omit({ seenThrough: true, wakeCommand: true })
  .extend({
    channelId: durableIdSchema,
    id: durableIdSchema,
    name: agentNameSchema,
    /** Fixed when the member is created, so a later workspace default never moves it. */
    model: modelConfigurationSchema,
  })
  .strict();
export type ChannelMember = z.output<typeof channelMemberSchema>;

export type ChannelAgent = Pick<ChannelMember, "id" | "name" | "role" | "status"> & {
  avatar?: AgentAvatar;
};
export type ChannelLead = ChannelAgent & {
  role: string;
  avatar: AgentAvatar;
};

export function compareChannelAgents(
  left: Pick<ChannelAgent, "name" | "id">,
  right: Pick<ChannelAgent, "name" | "id">,
): number {
  return left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
}

export function channelLead(id: string, status?: ChannelAgentStatus): ChannelLead {
  return {
    id,
    ...CHANNEL_LEAD_PROFILE,
    ...(status ? { status } : {}),
  };
}

export type ChannelMessageSender = ChannelActor | { type: "system" };

export type ChannelReaction = z.output<typeof channelReactionSchema>;

/** A shared file. Sharing it again only changes its title, never when it was first shared. */
const channelArtifactSchema = z
  .object({
    file: workspaceFileSchema,
    title: z.string().trim().min(1).max(160),
    sharedAt: z.string(),
  })
  .strict();
export type ChannelArtifact = z.output<typeof channelArtifactSchema> & {
  /** The shared file's identity, which tasks reference as `artifactId`. */
  id: string;
  /** Public resource address supplied by the server; never accepted as a command input. */
  url?: string;
};

export function channelArtifactsNewestFirst(
  artifacts: readonly ChannelArtifact[],
): ChannelArtifact[] {
  return [...artifacts].sort(
    (left, right) => Date.parse(right.sharedAt) - Date.parse(left.sharedAt),
  );
}

/** The shared artifact a message's `file:` link names. Agents write a URL-escaped path relative to
 *  their working directory, which is the Channel's directory or, without one, their own artifacts
 *  folder, so a relative link there names the newest session artifact at that path. */
export function linkedArtifact(
  href: string,
  { artifacts, directory }: { artifacts: readonly ChannelArtifact[]; directory?: string },
): ChannelArtifact | undefined {
  const path = fileLinkPath(href, directory);
  if (path === undefined) return undefined;
  if (path.startsWith("/")) {
    const id = workspaceFileId(sessionFileFromPath(path) ?? machineFile(path));
    return artifacts.find((artifact) => artifact.id === id);
  }
  return channelArtifactsNewestFirst(
    artifacts.filter(({ file }) => file.kind === "session" && file.path === path),
  )[0];
}

/** A `file:` link's decoded path: absolute, or relative only in a Channel without a directory. */
function fileLinkPath(href: string, directory?: string): string | undefined {
  const segments = (directory ?? "").split("/").filter(Boolean).map(encodeURIComponent);
  const base = ["file://", ...segments, ""].join("/");
  try {
    const path = decodeURIComponent(new URL(href, base).pathname);
    return directory || /^file:\//i.test(href) ? path : path.slice(1);
  } catch {
    return undefined;
  }
}

/** A titled, recurring prompt that privately wakes the lead. Only the lead adds or changes one. */
export const channelRoutineInputSchema = z
  .object({
    title: z.string().trim().min(1).max(80).describe("A short name for the routine."),
    schedule: cronSchema
      // One fixed minute can match at most once an hour.
      .refine(
        (schedule) => /^\d+(\s+\S+){4}$/.test(schedule),
        "Routines run at most hourly. Use a 5-field cron with one fixed minute, like 0 9 * * 1-5.",
      )
      .describe("A 5-field cron in local time with one fixed minute, like 0 9 * * 1-5."),
    prompt: z
      .string()
      .trim()
      .min(1)
      .max(2_000)
      .describe(
        "A self-contained prompt saying what to check or do each time the routine wakes you.",
      ),
  })
  .strict();

const channelRoutineSchema = channelRoutineInputSchema.extend({ id: durableIdSchema });
export type ChannelRoutine = z.output<typeof channelRoutineSchema>;

export const setChannelRoutineInputSchema = channelRoutineInputSchema.extend({
  routineId: durableIdSchema.optional().describe("The routine to change. Omit it to add one."),
});
export type SetChannelRoutineInput = z.output<typeof setChannelRoutineInputSchema>;

export const channelRoutineIdentitySchema = z
  .object({ channelId: durableIdSchema, routineId: durableIdSchema })
  .strict();

export const channelArtifactIdentitySchema = z
  .object({ channelId: durableIdSchema, artifactId: z.string().min(1) })
  .strict();

/** A mark, or the project's own icon. In tool input an image is a file, and on a Channel it is the
 *  server-relative URL of the Channel's stored copy, as it is in the message announcing it. */
export const channelAvatarSchema = z.union([
  agentAvatarSchema.extend({
    color: agentAvatarSchema.shape.color.describe(
      "A six-digit hex background color, distinct from the other channels' colors.",
    ),
  }),
  z
    .object({
      image: channelPathSchema.describe(
        "A square PNG, JPEG, or WebP of at most 256 KB, relative to your working directory.",
      ),
    })
    .strict(),
]);
export type ChannelAvatar = z.output<typeof channelAvatarSchema>;

export const channelSystemMessageContentSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("tasks_completed") }).strict(),
  z.object({ type: z.literal("member_joined"), member: channelMemberSchema }).strict(),
  z
    .object({
      type: z.literal("member_left"),
      actor: channelActorSchema,
      member: channelMemberSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("channel_renamed"),
      actor: channelActorSchema,
      name: channelNameSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("channel_avatar_changed"),
      actor: channelActorSchema,
      avatar: channelAvatarSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("channel_purpose_changed"),
      actor: channelActorSchema,
      purpose: channelPurposeSchema.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal("channel_directory_changed"),
      actor: channelActorSchema,
      directory: channelPathSchema.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal("preview_changed"),
      actor: channelActorSchema,
      preview: previewSchema.nullable(),
    })
    .strict(),
  z
    .object({
      type: z.enum(["artifact_shared", "artifact_removed"]),
      actor: channelActorSchema,
      // The message's own timestamp records when the file was shared or removed.
      artifact: channelArtifactSchema.omit({ sharedAt: true }),
    })
    .strict(),
  z
    .object({
      type: z.enum(["routine_scheduled", "routine_edited", "routine_deleted"]),
      routine: channelRoutineSchema,
    })
    .strict(),
]);
export type ChannelSystemMessageContent = z.output<typeof channelSystemMessageContentSchema>;

type ChannelMessageBase = {
  id: string;
  sequence: number;
  timestamp: string;
};

export type ChannelConversationMessage = ChannelMessageBase & {
  sender: ChannelActor;
  content: string;
  /** A reply to a top-level conversation message; thread replies cannot be nested. */
  threadRootSequence?: number;
  /** A thread reply also shown in the main transcript. */
  alsoPostToChannel?: true;
  /** The lead asks for the user's response; a later user message acknowledges it. */
  request?: true;
  /** Suggested answers to a request, which the user can post with one click. */
  replies?: string[];
  attachments?: AttachmentReference[];
  reactions?: ChannelReaction[];
};

export type ChannelSystemMessage = ChannelMessageBase & {
  sender: { type: "system" };
  content: ChannelSystemMessageContent;
  attachments?: never;
  reactions?: never;
  request?: never;
  replies?: never;
};

export type ChannelMessage = ChannelConversationMessage | ChannelSystemMessage;

export function isChannelSystemMessage(message: ChannelMessage): message is ChannelSystemMessage {
  return message.sender.type === "system";
}

/** Whether a message appears in the main transcript. */
export function isChannelTranscriptMessage(message: ChannelMessage): boolean {
  return (
    isChannelSystemMessage(message) ||
    message.threadRootSequence === undefined ||
    message.alsoPostToChannel === true
  );
}

/** One thread's replies and the user's read position in them. */
export type ChannelThread = {
  rootSequence: number;
  replyCount: number;
  latestSequence: number;
  seenThrough: number;
};

/** Canonical reduced state of one Channel; a snapshot is this value at one revision. */
export type ChannelState = {
  /** Advances with every durable detail change; messages have their own sequence. */
  revision: number;
  channel: Channel;
  lead: ChannelLead;
  members: ChannelMember[];
  messages: ChannelMessage[];
  /** Every thread with replies, including roots outside the message window. */
  threads: ChannelThread[];
  /** The sequences of messages the user bookmarked, in order; private to the user. */
  bookmarks: number[];
  /** Oldest first. */
  artifacts: ChannelArtifact[];
  /** Oldest first. */
  routines: ChannelRoutine[];
};

export type ChannelEvent = (
  | {
      type: "message";
      message: ChannelMessage;
      thread?: ChannelThread;
    }
  | {
      type: "thread_message";
      message: ChannelConversationMessage;
      thread: ChannelThread;
    }
  | {
      type: "thread_read";
      rootSequence: number;
      seenThrough: number;
    }
  | {
      type: "reaction";
      sequence: number;
      agentId: string;
      reaction: ChannelReaction["reaction"] | null;
    }
  | { type: "tasks"; tasks: ChannelTask[] }
  | { type: "model"; model: ModelConfiguration; updatedAt: string }
  | { type: "read"; seenThrough: number }
  | { type: "bookmarks"; bookmarks: number[] }
  | { type: "member"; member: ChannelMember }
  | { type: "status"; agentId: string; status?: ChannelAgent["status"] }
) & { revision: number };

/** Cached clients replay ordered details; only a new client or expired cursor needs a snapshot. */
export type ChannelSubscriptionEvent =
  | { type: "snapshot"; state: ChannelState }
  | { type: "resumed" }
  | ChannelEvent
  | { type: "deleted"; channelId: string };

export const createChannelInputSchema = z
  .object({
    name: channelNameSchema,
    purpose: channelPurposeSchema
      .optional()
      .describe("What the channel is for. Omit it to let the lead ask the user."),
    directory: channelDirectorySchema.optional(),
    model: modelConfigurationSchema,
  })
  .strict();

export const channelIdentitySchema = z.object({ channelId: durableIdSchema }).strict();

export const removeChannelMemberInputSchema = z.object({ agentId: durableIdSchema }).strict();

const channelChangesSchema = z
  .object({
    model: modelConfigurationSchema.optional(),
    name: channelNameSchema.optional().describe("The channel's new title."),
    purpose: channelPurposeSchema
      .nullable()
      .optional()
      .describe("What the channel is currently for, or null to clear it."),
    directory: channelDirectorySchema
      .nullable()
      .optional()
      .describe(
        "The working directory for all channel agents on their next execution, or null to clear it.",
      ),
    preview: previewSchema
      .nullable()
      .optional()
      .describe(
        "The current runnable preview: a URL or an existing screenId, or null to clear it.",
      ),
    avatar: channelAvatarSchema
      .optional()
      .describe(
        "The channel's avatar, drawn in a rounded square. Prefer the project's own icon, converted or cropped with sips when needed. Otherwise design a mark.",
      ),
  })
  .strict();
export type ChannelChanges = z.output<typeof channelChangesSchema>;

export const editChannelInputSchema = channelChangesSchema
  .pick({ name: true, purpose: true, model: true })
  .extend({
    ...channelIdentitySchema.shape,
    group: entityGroupSchema.optional(),
  })
  .refine(({ channelId: _channelId, ...changes }) => hasChanges(changes), {
    message: "Change the channel name, purpose, lead model, or group.",
  });

export const updateChannelInputSchema = channelChangesSchema
  .omit({ model: true })
  .refine(hasChanges, {
    message: "Update the name, purpose, directory, preview, avatar, or any combination of them.",
  });

/** What a person can attach to a post. Attachments travel inline in it, so each file stays under
 *  the cap until larger ones get an upload of their own. */
export const CHANNEL_ATTACHMENTS = { accept: "image/*,video/*", maxBytes: 20_000_000 };

/** How a message joins a thread, shared by the browser and agent tools. */
export const channelThreadReplyShape = {
  threadRootSequence: z.number().int().positive().optional(),
  alsoPostToChannel: z.literal(true).optional(),
};

export const alsoPostRequiresThread = [
  ({
    threadRootSequence,
    alsoPostToChannel,
  }: {
    threadRootSequence?: number;
    alsoPostToChannel?: true;
  }) => !alsoPostToChannel || threadRootSequence !== undefined,
  { message: "Only a thread reply can also be sent to the channel." },
] as const;

export const postChannelMessageInputSchema = z
  .object({
    id: durableIdSchema,
    channelId: durableIdSchema,
    content: channelMessageTextSchema,
    attachments: z
      .array(
        attachmentsSchema.element.extend({
          mimeType: z.string().refine((type) => acceptsType(CHANNEL_ATTACHMENTS.accept, type)),
          base64: z.string().max(Math.ceil(CHANNEL_ATTACHMENTS.maxBytes / 3) * 4),
        }),
      )
      .optional(),
    ...channelThreadReplyShape,
  })
  .strict()
  .refine(({ content, attachments }) => content.length > 0 || (attachments?.length ?? 0) > 0, {
    message: "A message or attachment is required",
  })
  .refine(...alsoPostRequiresThread);

/** How much of the Channel an agent's read brings beside its messages. */
export const channelReadDetailSchema = z.enum(["compact", "tasks", "full"]);
export type ChannelReadDetail = z.output<typeof channelReadDetailSchema>;

export const markChannelReadInputSchema = z
  .object({
    channelId: durableIdSchema,
    sequence: z.number().int().nonnegative(),
  })
  .strict();

export const markChannelThreadReadInputSchema = markChannelReadInputSchema.extend({
  rootSequence: z.number().int().positive(),
});

export const channelThreadIdentitySchema = channelIdentitySchema.extend({
  rootSequence: z.number().int().positive(),
});

export const bookmarkChannelMessageInputSchema = z
  .object({
    channelId: durableIdSchema,
    sequence: z.number().int().positive(),
    bookmarked: z.boolean(),
  })
  .strict();

export type BookmarkChannelMessageInput = z.output<typeof bookmarkChannelMessageInputSchema>;
export type CreateChannelInput = z.output<typeof createChannelInputSchema>;
export type EditChannelInput = z.output<typeof editChannelInputSchema>;
export type PostChannelMessageInput = z.output<typeof postChannelMessageInputSchema>;
export type UpdateChannelInput = z.output<typeof updateChannelInputSchema>;

type ChannelReadPosition = Pick<Channel, "latestSequence" | "seenThrough">;

/** The read position that unread messages follow, or null when everything has been read. */
export function channelUnreadAfter(channel: ChannelReadPosition): number | null {
  return channel.latestSequence > channel.seenThrough ? channel.seenThrough : null;
}

/** Complete delivery policy for user, lead, and member messages. */
export function resolveChannelAudience({
  content,
  sender,
  lead,
  members,
  acknowledgedRequest = false,
}: {
  content: string;
  sender: ChannelActor;
  lead: ChannelAgent;
  members: readonly ChannelAgent[];
  /** Persistence established that this user reply acknowledged a pending request. */
  acknowledgedRequest?: boolean;
}): ChannelAgent[] {
  const { handles, mentionAll } = extractAgentMentionHandles(content);
  const senderId = sender.type === "agent" ? sender.agentId : undefined;
  if (!mentionAll && handles.size === 0) return lead.id === senderId ? [] : [lead];
  return [lead, ...members].filter(
    (agent) =>
      agent.id !== senderId &&
      (mentionAll ||
        handles.has(agentHandleFromName(agent.name)) ||
        (acknowledgedRequest && agent.id === lead.id)),
  );
}

/** An audience by name, or "Everyone" when it's every agent the sender could reach. */
export function channelAudienceLabel(
  audience: readonly ChannelAgent[],
  reachableCount: number,
): string {
  return audience.length > 1 && audience.length === reachableCount
    ? "Everyone"
    : audience.map(({ name }) => name).join(", ");
}
