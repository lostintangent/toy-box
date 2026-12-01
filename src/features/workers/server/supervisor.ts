// Trusted Worker spawning. The supervisor admits ownership, then centralizes inherited
// configuration, exact completion, cancellation, and owner-supplied retention.

import { workerParentSessionId, type Worker, type WorkerOwner } from "../model";
import type { SessionCompletion, SessionLaunch } from "@sessions/model";
import { createWorker, WorkerDatabase } from "./database";
import { getStateDatabase } from "@/server/database";
import { getProcessValue } from "@/shared/server/processState";
import {
  createSession,
  deleteSession,
  getSessionSnapshot,
  getSessionDirectory,
} from "@sessions/server/runtime";
import { startWorkerRun, WorkerCanceledError } from "./registry";

export type WorkerRetention =
  | "ephemeral"
  | "durable"
  | ((worker: Worker, completion: SessionCompletion) => boolean | Promise<boolean>);

export type WorkerSpawn<Owner extends WorkerOwner = WorkerOwner, Value = void> = SessionLaunch &
  Pick<Worker, "name"> & {
    metadata?: unknown;
    owner: Owner;
    /** A trusted owner may share its own ID, as a Channel does with its lead. */
    sessionId?: string;
    retention: WorkerRetention;
    /** Persist ownership with an owner-specific admission, before execution starts. */
    admit?: (worker: Worker & Owner) => Promise<Value>;
  };

const startupSweep = getProcessValue<{ promise?: Promise<void> }>(
  "worker-startup-sweep",
  () => ({}),
);

/** Admit trusted owner-supplied work as a durable Worker, then run it through execution and cleanup. */
export function spawnWorker<Owner extends WorkerOwner, Value>(
  input: WorkerSpawn<Owner, Value> & Required<Pick<WorkerSpawn<Owner, Value>, "admit">>,
): Promise<{ sessionId: string; value: Value }>;
export function spawnWorker(input: WorkerSpawn): Promise<{ sessionId: string; value: void }>;
export function spawnWorker<Owner extends WorkerOwner, Value>(
  input: WorkerSpawn<Owner, Value>,
): Promise<{ sessionId: string; value: Value | void }> {
  const { message: inputMessage, location, retention } = input;
  const worker = createWorker(
    {
      ...input.owner,
      // A retention callback can't outlive this process, so its Worker persists as durable,
      // and its owner recognizes interrupted work because the Worker is no longer active.
      ephemeral: retention === "ephemeral",
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
    },
    input.sessionId,
  );
  const sessionId = worker.sessionId;
  const parentSessionId = workerParentSessionId(worker);
  const admission = Promise.withResolvers<{ sessionId: string; value: Value | void }>();
  const completion = startWorkerRun(worker, execute);
  // Failures reject admission until it settles; afterward they belong to completion.
  void completion.catch((error) => {
    admission.reject(error);
    if (!(error instanceof WorkerCanceledError)) console.error("Worker failed:", error);
  });
  return admission.promise;

  async function execute(signal: AbortSignal): Promise<SessionCompletion> {
    await ensureWorkersSwept();
    signal.throwIfAborted();
    // A rejected admission committed nothing, so cleanup only takes over once it commits.
    const admitted = {
      sessionId,
      value: await (input.admit
        ? input.admit(worker)
        : new WorkerDatabase(await getStateDatabase()).create(worker)),
    };
    let started = false;
    let result: SessionCompletion;
    try {
      signal.throwIfAborted();
      const [parentDirectory, parentSnapshot] = await Promise.all([
        location?.directory === undefined && parentSessionId
          ? getSessionDirectory(parentSessionId)
          : undefined,
        inputMessage.model === undefined && parentSessionId
          ? getSessionSnapshot(parentSessionId)
          : undefined,
      ]);
      signal.throwIfAborted();
      const message = {
        ...inputMessage,
        model: inputMessage.model ?? parentSnapshot?.model,
      };

      const starting = createSession(sessionId, message, {
        directory: location?.directory ?? parentDirectory,
        parentSessionId,
        useWorktree: location?.useWorktree ?? false,
        ...(worker.name === undefined ? {} : { name: worker.name }),
      });
      // Session acquisition is registered synchronously: follow-ups can now join its mailbox.
      admission.resolve(admitted);
      const receipt = await starting;
      signal.throwIfAborted();
      started = true;
      result = await receipt.waitForCompletion();
      signal.throwIfAborted();
    } catch (error) {
      if (signal.aborted) {
        // A canceled Worker that never started has nothing to keep. A started durable one stays
        // for follow-up, like any stopped session.
        if (!started || worker.ephemeral) return cleanUpFailedSpawn(sessionId, signal.reason);
        throw signal.reason;
      }
      admission.resolve(admitted);
      result = { status: "failed", error: error instanceof Error ? error.message : String(error) };
    }

    // Retention and cleanup are part of completion, but their failures are not execution outcomes.
    await applyRetention(sessionId, retention, result, signal);
    return result;
  }
}

/** Delete workers whose supervising process ended before their completion. */
export async function sweepAbandonedWorkers(): Promise<void> {
  const sessionIds = await new WorkerDatabase(await getStateDatabase()).listEphemeralIds();
  for (const sessionId of sessionIds) {
    await deleteSession(sessionId);
  }
}

export function ensureWorkersSwept(): Promise<void> {
  return (startupSweep.promise ??= sweepAbandonedWorkers().catch((error) => {
    startupSweep.promise = undefined;
    throw error;
  }));
}

async function applyRetention(
  sessionId: string,
  retention: WorkerRetention,
  completion: SessionCompletion,
  signal: AbortSignal,
): Promise<void> {
  let retain = retention === "durable";
  if (typeof retention === "function") {
    const worker = await new WorkerDatabase(await getStateDatabase()).get(sessionId);
    signal.throwIfAborted();
    // Ownership went with a Session deleted during the run, so nothing is left to retain.
    if (!worker) return;
    retain = await retention(worker, completion);
  }
  signal.throwIfAborted();
  if (!retain) await deleteSession(sessionId);
}

async function cleanUpFailedSpawn(sessionId: string, spawnError: unknown): Promise<never> {
  try {
    await deleteSession(sessionId);
  } catch (cleanupError) {
    throw new AggregateError(
      [spawnError, cleanupError],
      `Worker ${sessionId} failed to spawn and could not be cleaned up.`,
    );
  }
  throw spawnError;
}
