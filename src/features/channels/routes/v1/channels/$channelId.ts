import { createFileRoute } from "@tanstack/react-router";
import { editChannelInputSchema } from "@channels/model";
import { deleteChannel, editChannel } from "@channels/server";
import { subscribeToChannel } from "@channels/server/stream";
import { NotFoundError, readInput, respond } from "@/shared/server/http";
import { createSseResponse, readCursor } from "@/shared/server/sse";

export const Route = createFileRoute("/api/v1/channels/$channelId")({
  server: {
    handlers: {
      GET: ({ params, request }) =>
        createSseResponse(request, (send, close) =>
          subscribeToChannel(params.channelId, send, close, readCursor(request)),
        ),
      PATCH: ({ params, request }) =>
        respond(`edit Channel ${params.channelId}`, async () => {
          const input = await readInput(request, editChannelInputSchema, params);
          return editChannel(input);
        }),
      DELETE: ({ params }) =>
        respond(`delete Channel ${params.channelId}`, async () => {
          if (!(await deleteChannel(params.channelId))) throw new NotFoundError("Channel");
        }),
    },
  },
});
