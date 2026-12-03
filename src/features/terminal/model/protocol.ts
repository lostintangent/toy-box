import { z } from "zod";

/** A terminal's columns or rows, clamped to what the server's terminal holds. */
const sizeSchema = (min: number) =>
  z.coerce
    .number()
    .int()
    .positive()
    .transform((size) => Math.min(Math.max(size, min), 2048));

const colsSchema = sizeSchema(2);
const rowsSchema = sizeSchema(1);

/** The terminal session a socket shows, and its size, named in the socket's URL. */
export const terminalAttachSchema = z.object({
  id: z.string().min(1),
  cols: colsSchema.optional(),
  rows: rowsSchema.optional(),
});

export const terminalClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("resize"),
    cols: colsSchema,
    rows: rowsSchema,
  }),
  /** The client is done with the shell, such as its tab closing, so the server ends it. */
  z.object({ type: z.literal("exit") }),
]);

export type TerminalClientMessage = z.infer<typeof terminalClientMessageSchema>;

export type TerminalServerMessage =
  | { type: "ready"; resumed: boolean }
  /** The size the server took for a resize, at its place in the output. */
  | { type: "resize"; cols: number; rows: number }
  | { type: "exit" };

/** Another socket took the shell, so this one stops reconnecting until its user types. */
export const CLOSE_CODE_REPLACED = 4000;
