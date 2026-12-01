import { z } from "zod";

/**
 * How a session shows a message another feature sent it. The sender writes the prompt the agent
 * receives separately, so history keeps only this display.
 */
const sessionSystemMessageSchema = z
  .object({
    label: z.string().min(1),
    body: z.string().min(1).optional(),
  })
  .strict();

export type SessionSystemMessage = z.infer<typeof sessionSystemMessageSchema>;

const SYSTEM_MESSAGE_PREFIX = "toybox-system:";

/** Providers keep this display representation in native history alongside the model prompt. */
export function encodeSystemMessage(message: SessionSystemMessage): string {
  return `${SYSTEM_MESSAGE_PREFIX}${JSON.stringify(message)}`;
}

export function decodeSystemMessage(content: string): SessionSystemMessage | undefined {
  if (!content.startsWith(SYSTEM_MESSAGE_PREFIX)) return undefined;
  try {
    const result = sessionSystemMessageSchema.safeParse(
      JSON.parse(content.slice(SYSTEM_MESSAGE_PREFIX.length)),
    );
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}
