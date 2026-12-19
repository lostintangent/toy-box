import { createServerFn } from "@tanstack/react-start";
import type { ChannelCatalogEntry, ChannelMessage } from "@channels/model";
import {
  bookmarkChannelMessageInputSchema,
  channelIdentitySchema,
  channelThreadIdentitySchema,
  createChannelMemberInputSchema,
  createChannelInputSchema,
  editChannelInputSchema,
  markChannelReadInputSchema,
  markChannelThreadReadInputSchema,
  postChannelMessageInputSchema,
  removeChannelMemberInputSchema,
  channelArtifactIdentitySchema,
  channelRoutineIdentitySchema,
  updateChannelMemberInputSchema,
} from "@channels/model";
import * as channels from ".";
import { NotFoundError } from "@/shared/server/http";
export const listChannels = createServerFn({ method: "GET" }).handler(() =>
  channels.listChannels(),
);

export const createChannel = createServerFn({ method: "POST" })
  .validator(createChannelInputSchema)
  .handler(({ data }): Promise<ChannelCatalogEntry> => channels.createChannel(data));

export const createChannelMember = createServerFn({ method: "POST" })
  .validator(createChannelMemberInputSchema)
  .handler(({ data }) => channels.createChannelMember(data));

export const updateChannelMember = createServerFn({ method: "POST" })
  .validator(updateChannelMemberInputSchema)
  .handler(({ data }) => channels.updateChannelMember(data));

export const editChannel = createServerFn({ method: "POST" })
  .validator(editChannelInputSchema)
  .handler(({ data }): Promise<ChannelCatalogEntry> => channels.editChannel(data));

export const deleteChannel = createServerFn({ method: "POST" })
  .validator(channelIdentitySchema)
  .handler(({ data }): Promise<boolean> => channels.deleteChannel(data.channelId));

export const removeChannelMember = createServerFn({ method: "POST" })
  .validator(removeChannelMemberInputSchema)
  .handler(({ data }) => channels.removeChannelMember(data.agentId, { type: "user" }));

export const deleteChannelRoutine = createServerFn({ method: "POST" })
  .validator(channelRoutineIdentitySchema)
  .handler(({ data }): Promise<boolean> =>
    channels.deleteChannelRoutine(data.channelId, data.routineId),
  );

export const removeChannelArtifact = createServerFn({ method: "POST" })
  .validator(channelArtifactIdentitySchema)
  .handler(({ data }): Promise<boolean> =>
    channels.removeChannelArtifact(data.channelId, data.artifactId, { type: "user" }),
  );

export const runChannelRoutine = createServerFn({ method: "POST" })
  .validator(channelRoutineIdentitySchema)
  .handler(({ data }): Promise<boolean> =>
    channels.runChannelRoutine(data.channelId, data.routineId),
  );

export const markChannelRead = createServerFn({ method: "POST" })
  .validator(markChannelReadInputSchema)
  .handler(async ({ data }): Promise<void> => {
    await channels.markChannelRead(data.channelId, data.sequence);
  });

export const markChannelThreadRead = createServerFn({ method: "POST" })
  .validator(markChannelThreadReadInputSchema)
  .handler(async ({ data }) => {
    const thread = await channels.markChannelThreadRead(
      data.channelId,
      data.rootSequence,
      data.sequence,
    );
    if (!thread) throw new NotFoundError("Thread");
    return { seenThrough: thread.seenThrough };
  });

export const getChannelThread = createServerFn({ method: "GET" })
  .validator(channelThreadIdentitySchema)
  .handler(async ({ data }) => {
    const thread = await channels.getChannelThread(data.channelId, data.rootSequence);
    if (!thread) throw new NotFoundError("Thread");
    return thread;
  });

export const bookmarkChannelMessage = createServerFn({ method: "POST" })
  .validator(bookmarkChannelMessageInputSchema)
  .handler(({ data }): Promise<void> => channels.bookmarkChannelMessage(data));

export const postChannelMessage = createServerFn({ method: "POST" })
  .validator(postChannelMessageInputSchema)
  .handler(({ data }): Promise<ChannelMessage> =>
    channels.postChannelMessage(data, { type: "user" }),
  );
