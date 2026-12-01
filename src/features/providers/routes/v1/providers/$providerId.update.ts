import { createFileRoute } from "@tanstack/react-router";
import { updateProvider } from "@providers/server";
import { disableIdleTimeout, respond } from "@/shared/server/http";

export const Route = createFileRoute("/api/v1/providers/$providerId/update")({
  server: {
    handlers: {
      POST: ({ request, params: { providerId } }) => {
        disableIdleTimeout(request);
        return respond(`update ${providerId}`, () => updateProvider(providerId));
      },
    },
  },
});
