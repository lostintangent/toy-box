import { mutationOptions } from "@tanstack/react-query";
import type {
  BookmarkChannelMessageInput,
  ChannelCatalogEntry,
  ChannelConversationMessage,
  CreateChannelMemberInput,
  CreateChannelInput,
  EditChannelInput,
  PostChannelMessageInput,
  UpdateChannelMemberInput,
} from "@channels/model";
import {
  channelQueries,
  type ChannelQueryData,
  type ChannelThreadQueryData,
} from "@channels/queries";
import { applyWorkspaceEvent, optimisticMutation } from "@workspace/sync";
import type { EntityGroup } from "@/shared/entityGroup";
import {
  bookmarkChannelMessage,
  createChannel,
  createChannelMember,
  deleteChannel,
  deleteChannelRoutine,
  editChannel,
  markChannelRead,
  markChannelThreadRead,
  postChannelMessage,
  removeChannelArtifact,
  removeChannelMember,
  runChannelRoutine,
  updateChannelMember,
} from "@channels/server/functions";

export const channelMutations = {
  create: () =>
    mutationOptions({
      mutationFn: (input: CreateChannelInput) => createChannel({ data: input }),
      // Refresh rather than apply the returned row, which could overwrite a newer live upsert.
      onSuccess: (_channel, _input, _result, { client }) => channelQueries.list.refresh(client),
    }),
  createMember: () =>
    mutationOptions({
      mutationFn: (input: CreateChannelMemberInput) => createChannelMember({ data: input }),
    }),
  updateMember: () =>
    mutationOptions({
      mutationFn: (input: UpdateChannelMemberInput) => updateChannelMember({ data: input }),
    }),
  edit: () =>
    mutationOptions({
      mutationFn: (input: EditChannelInput) => editChannel({ data: input }),
      // Refresh rather than apply the returned row, which could overwrite a newer live upsert.
      onSuccess: (_channel, _input, _result, { client }) => channelQueries.list.refresh(client),
    }),
  setGroup: () =>
    optimisticMutation(
      ({ channel, group }: { channel: ChannelCatalogEntry; group: EntityGroup }) => ({
        type: "channel.upserted",
        channel: { ...channel, group },
      }),
      ({ channel, group }) => editChannel({ data: { channelId: channel.id, group } }),
    ),
  delete: (channelId: string) =>
    mutationOptions({
      mutationFn: () => deleteChannel({ data: { channelId } }),
      onSuccess: (_deleted, _variables, _result, { client }) => {
        applyWorkspaceEvent(client, { type: "channel.deleted", channelId });
      },
    }),
  removeMember: (agentId: string) =>
    mutationOptions({
      mutationFn: () => removeChannelMember({ data: { agentId } }),
    }),
  runRoutine: (channelId: string) =>
    mutationOptions({
      mutationFn: (routineId: string) => runChannelRoutine({ data: { channelId, routineId } }),
    }),
  deleteRoutine: (channelId: string) =>
    mutationOptions({
      mutationFn: (routineId: string) => deleteChannelRoutine({ data: { channelId, routineId } }),
    }),
  removeArtifact: (channelId: string) =>
    mutationOptions({
      mutationFn: (artifactId: string) =>
        removeChannelArtifact({ data: { channelId, artifactId } }),
    }),
  markRead: () =>
    mutationOptions({
      mutationFn: (input: { channelId: string; sequence: number }) =>
        markChannelRead({ data: input }),
    }),
  markThreadRead: () =>
    mutationOptions({
      mutationFn: ({
        channelId,
        rootSequence,
        sequence,
      }: {
        channelId: string;
        rootSequence: number;
        sequence: number;
      }) => markChannelThreadRead({ data: { channelId, rootSequence, sequence } }),
      onSuccess: ({ seenThrough }, { channelId, rootSequence }, _result, { client }) =>
        client.setQueryData<ChannelThreadQueryData>(
          channelQueries.thread(channelId, rootSequence).queryKey,
          (thread) =>
            thread && {
              ...thread,
              thread: {
                ...thread.thread,
                seenThrough: Math.max(thread.thread.seenThrough, seenThrough),
              },
            },
        ),
    }),
  bookmark: () =>
    mutationOptions({
      mutationFn: (input: BookmarkChannelMessageInput) => bookmarkChannelMessage({ data: input }),
    }),
  post: () =>
    mutationOptions({
      mutationFn: (input: PostChannelMessageInput) => postChannelMessage({ data: input }),
      // A pending post follows the transcript until its echo replaces it by ID. A failure
      // removes only this copy, never the echo.
      onMutate: (
        { channelId, id, content, attachments, threadRootSequence, alsoPostToChannel },
        { client },
      ) => {
        if (threadRootSequence !== undefined && !alsoPostToChannel) return;
        const { queryKey } = channelQueries.detail(channelId);
        const state = client.getQueryData<ChannelQueryData | null>(queryKey);
        if (!state) return;
        const pending: ChannelConversationMessage = {
          id,
          sequence:
            Math.max(state.channel.latestSequence, state.messages.at(-1)?.sequence ?? 0) + 1,
          sender: { type: "user" },
          content,
          ...(threadRootSequence !== undefined ? { threadRootSequence, alsoPostToChannel } : {}),
          ...(attachments
            ? {
                attachments: attachments.map(({ mimeType, base64 }, index) => ({
                  name: `${mimeType.startsWith("video/") ? "Video" : "Image"} ${index + 1}`,
                  url: `data:${mimeType};base64,${base64}`,
                  mimeType,
                })),
              }
            : {}),
          timestamp: new Date().toISOString(),
        };
        client.setQueryData<ChannelQueryData>(queryKey, {
          ...state,
          messages: [...state.messages, pending],
        });
        return pending;
      },
      onError: (_error, { channelId }, sent, { client }) =>
        client.setQueryData<ChannelQueryData | null>(
          channelQueries.detail(channelId).queryKey,
          (state) =>
            state && { ...state, messages: state.messages.filter((message) => message !== sent) },
        ),
    }),
};
