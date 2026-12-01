import { createFileRoute } from "@tanstack/react-router";
import { editServer, editServerInputSchema, getServer } from "@workspace/server/installation";
import { readInput, respond } from "@/shared/server/http";

export const Route = createFileRoute("/api/v1/server/")({
  server: {
    handlers: {
      GET: () => respond("read the server", getServer),
      PATCH: ({ request }) =>
        respond("edit the server's details", async () =>
          editServer(await readInput(request, editServerInputSchema)),
        ),
    },
  },
});
