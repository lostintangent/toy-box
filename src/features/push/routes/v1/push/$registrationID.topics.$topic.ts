import { createFileRoute } from "@tanstack/react-router";
import { pushRegistrationIdSchema, pushSubscriptionSchema } from "@push/model";
import { subscribeInstall, unsubscribeInstall } from "@push/server";
import { invalidRequest, NotFoundError, readInput, respond } from "@/shared/server/http";

export const Route = createFileRoute("/api/v1/push/$registrationID/topics/$topic")({
  server: {
    handlers: {
      PUT: ({ params, request }) =>
        respond(`subscribe to ${params.topic}`, async () => {
          if (!(await subscribeInstall(await readInput(request, pushSubscriptionSchema, params))))
            throw new NotFoundError("Push registration");
        }),
      DELETE: ({ params: { registrationID, topic } }) =>
        respond(`unsubscribe from ${topic}`, async () => {
          if (!pushRegistrationIdSchema.safeParse(registrationID).success) throw invalidRequest();
          await unsubscribeInstall(registrationID, topic);
        }),
    },
  },
});
