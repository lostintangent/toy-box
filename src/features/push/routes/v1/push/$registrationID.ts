import { createFileRoute } from "@tanstack/react-router";
import { pushRegistrationIdSchema, pushRegistrationSchema } from "@push/model";
import { registerInstall, removeInstall } from "@push/server";
import { invalidRequest, readInput, respond } from "@/shared/server/http";

export const Route = createFileRoute("/api/v1/push/$registrationID")({
  server: {
    handlers: {
      PUT: ({ params, request }) =>
        respond("register an install", async () => {
          const created = await registerInstall(
            await readInput(request, pushRegistrationSchema, params),
          );
          return new Response(null, { status: created ? 201 : 204 });
        }),
      DELETE: ({ params: { registrationID } }) =>
        respond("remove an install", async () => {
          if (!pushRegistrationIdSchema.safeParse(registrationID).success) throw invalidRequest();
          await removeInstall(registrationID);
        }),
    },
  },
});
