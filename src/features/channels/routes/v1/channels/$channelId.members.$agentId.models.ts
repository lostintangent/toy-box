import { createFileRoute } from "@tanstack/react-router";
import { getChannelMember } from "@channels/server";
import { getModelChoices } from "@providers/server";
import { NotFoundError, respond } from "@/shared/server/http";

/** Model choices stay within the member's provider, which its session can never change. */
export const Route = createFileRoute("/api/v1/channels/$channelId/members/$agentId/models")({
  server: {
    handlers: {
      GET: ({ params: { channelId, agentId } }) =>
        respond(`list models for member ${agentId}`, async () => {
          const member = await getChannelMember(channelId, agentId);
          if (!member) throw new NotFoundError("Channel member");
          const { provider } = member.model;
          return { provider, ...(await getModelChoices(provider)) };
        }),
    },
  },
});
