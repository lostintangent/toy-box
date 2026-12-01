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

/** The tab a socket shows the PTY of, and its size, named in the socket's URL. */
export const terminalAttachSchema = z.object({
  clientId: z.string().min(1),
  cols: colsSchema.optional(),
  rows: rowsSchema.optional(),
});

export const terminalClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("resize"),
    cols: colsSchema,
    rows: rowsSchema,
  }),
  z.object({ type: z.literal("close") }),
]);

/** Another socket took the shell, so this one stops reconnecting until its user types. */
export const CLOSE_CODE_REPLACED = 4000;

export type TerminalClientMessage = z.infer<typeof terminalClientMessageSchema>;

export type TerminalServerMessage =
  | { type: "ready"; resumed: boolean }
  /** The size the server took for a resize, at its place in the output. */
  | { type: "resize"; cols: number; rows: number }
  | { type: "exit" };
