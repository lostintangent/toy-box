import { createFileRoute } from "@tanstack/react-router";
import { listProviders } from "@providers/server";
import { respond } from "@/shared/server/http";

export const Route = createFileRoute("/api/v1/providers/")({
  server: {
    handlers: {
      GET: () => respond("list providers", async () => ({ providers: await listProviders() })),
    },
  },
});
