import { createFileRoute } from "@tanstack/react-router";
import { getSessionProvider } from "@providers/server";
import { respond } from "@/shared/server/http";

export const Route = createFileRoute("/api/v1/providers/$providerId/subscription")({
  server: {
    handlers: {
      GET: ({ params: { providerId } }) =>
        respond(
          `read ${providerId} subscription`,
          async () => (await getSessionProvider(providerId).readSubscription()) ?? null,
        ),
    },
  },
});
