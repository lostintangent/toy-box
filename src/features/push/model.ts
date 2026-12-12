import { z } from "zod";

export const pushRegistrationIdSchema = z.uuid();
export const pushRegistrationSchema = z.strictObject({
  registrationID: pushRegistrationIdSchema,
  token: z.string().regex(/^(?:[0-9a-f]{2}){1,512}$/i),
  environment: z.enum(["sandbox", "production"]),
});
const subscriptionKey = { registrationID: pushRegistrationIdSchema, topic: z.string() };
export const pushSubscriptionSchema = z.union([
  z.strictObject({
    ...subscriptionKey,
    token: z.null().default(null),
    startedAt: z.null().default(null),
  }),
  z.strictObject({
    ...subscriptionKey,
    token: pushRegistrationSchema.shape.token,
    startedAt: z.number().finite().nonnegative(),
  }),
]);
export type PushRegistration = z.output<typeof pushRegistrationSchema>;
export type PushSubscription = z.output<typeof pushSubscriptionSchema>;
export type TopicSubscription = PushRegistration & {
  topic: string;
  pushType: "alert" | "liveactivity";
};

export type NotificationEvent = {
  type: "notification";
  /** APNs collapse identity, at most 64 UTF-8 bytes. */
  key: string;
  title: string;
  body: string;
  category: string;
  threadID?: string;
  data: Record<string, unknown>;
};
export type UpdateEvent = {
  type: "update";
  /** Timeless content that decides whether an update changed. Times enter only through `render`,
   *  or every flush would count as a change and spend Apple's update budget. */
  value: object;
  attention?: string | number;
  ending: boolean;
  dismissImmediately?: boolean;
  render(timestamp: number, byteLimit: number): object | undefined;
};
type PushEvent = NotificationEvent | UpdateEvent;
export type PushPublication = PushEvent | (() => Promise<PushEvent | undefined>);
