// Inbox dispatch, results, and retention over owned Workers.

import {
  deleteWorker,
  initializeWorkerMetadata,
  isWorkerActive,
  listWorkers,
  spawnWorker,
  updateWorker,
} from "@workers/server";
import type { Worker } from "@workers/model";
import { broadcast } from "@workspace/server/events";
import type { SessionCompletion, SessionLaunch } from "@sessions/model";
import { inboxEntryFromWorker, type InboxEntry, type InboxResult } from "../model";

export async function listInboxEntries(): Promise<InboxEntry[]> {
  return (await listWorkers("inbox")).map((worker) =>
    inboxEntryFromWorker(worker, isWorkerActive(worker.sessionId)),
  );
}

/** Accept an Inbox task without attaching a client to its Worker. */
export async function dispatchInboxTask(input: SessionLaunch): Promise<{ sessionId: string }> {
  const { sessionId } = await spawnWorker({
    ...input,
    owner: { type: "inbox" },
    retention: retainInboxResult,
  });
  broadcast({ type: "inbox.changed" });
  return { sessionId };
}

/** A reported or unreadable result wins over its run's failure. A clean run without one leaves
 *  nothing to keep. */
async function retainInboxResult(worker: Worker, completion: SessionCompletion): Promise<boolean> {
  if (worker.metadata !== undefined) return true;
  if (completion.status === "completed") return false;

  const error = completion.error
    ? `This task failed: ${completion.error}`.slice(0, 4000)
    : "This task stopped before reporting an Inbox result.";
  // A result reported since the Worker was read still wins.
  if (await initializeWorkerMetadata(worker.sessionId, "inbox", { error })) {
    broadcast({ type: "inbox.changed" });
  }
  return true;
}

export async function sendToInbox(sessionId: string, result: InboxResult): Promise<void> {
  await updateWorker(sessionId, { metadata: result });
  broadcast({ type: "inbox.changed" });
}

export function deleteInboxEntry(entryId: string): Promise<boolean> {
  return deleteWorker(entryId, "inbox");
}
