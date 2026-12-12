import { z } from "zod";
import type { Worker } from "@workers/model";

const safePathSegmentSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (value) =>
      value !== "." &&
      value !== ".." &&
      !value.includes("/") &&
      !value.includes("\\") &&
      !value.includes("\0"),
    "Must be one safe path segment",
  );

const inboxArtifactPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine(
    (path) =>
      !path.startsWith("~/") &&
      path.split("/").every((segment) => safePathSegmentSchema.safeParse(segment).success),
    "Must be a relative file path beneath this session's artifacts directory",
  );

export type InboxEntry = {
  id: string;
  createdAt: string;
} & (
  | { kind: "pending" }
  | { kind: "result"; message: string; artifact?: string }
  | { kind: "error"; error: string }
);

declare module "@workspace/model/events" {
  interface WorkspaceEvents {
    inbox: { type: "inbox.changed" };
  }
}

declare module "@workspace/model/panes" {
  interface WorkspacePanes {
    /** The one Inbox, which the workspace shows when nothing else is open. */
    inbox: {};
  }
}

export const INBOX_PANE = { kind: "inbox", id: "inbox" } as const;

export const inboxEntryIdInputSchema = z.object({
  entryId: safePathSegmentSchema.describe("The Inbox entry ID"),
});

export const inboxResultSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe("The concise Inbox message to show the user"),
  artifact: inboxArtifactPathSchema
    .optional()
    .describe(
      "An existing file relative to this session's artifacts directory, such as reports/research.md. Write the file before calling this tool.",
    ),
});

export type InboxResult = z.infer<typeof inboxResultSchema>;

const inboxFailureSchema = z.object({
  error: z.string().trim().min(1).max(4000),
});

/** A Worker without an outcome is pending while it's active and interrupted once it isn't. */
export function inboxEntryFromWorker(
  worker: Extract<Worker, { type: "inbox" }>,
  active: boolean,
): InboxEntry {
  const entry = { id: worker.sessionId, createdAt: worker.createdAt };
  if (worker.metadata === undefined) {
    if (active) return { ...entry, kind: "pending" };
    const error =
      "This task was interrupted before Inbox recorded its outcome. Some work may already have completed.";
    return { ...entry, kind: "error", error };
  }

  const result = inboxResultSchema.safeParse(worker.metadata);
  if (result.success) return { ...entry, kind: "result", ...result.data };
  const failure = inboxFailureSchema.safeParse(worker.metadata);
  if (failure.success) return { ...entry, kind: "error", ...failure.data };
  return { ...entry, kind: "error", error: "This Inbox result could not be read." };
}
