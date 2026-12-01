// Public operations for the session runtime. Callers create, recreate, or deliver
// without subscribing, and subscribe separately from a revision cursor. Every
// mutation acquires the same live runtime.

import { SessionNotFoundError, type SessionConnection } from "@providers/server/provider";
import { listSessionArtifacts } from "../artifacts";
import type { SessionQuestionAnswer } from "@sessions/model/protocol";
import type {
  SessionCompletion,
  SessionLaunch,
  SessionMessage,
  SessionState,
  SessionSubscriptionEvent,
  SessionSystemMessage,
} from "@sessions/model";
import { latestMessages } from "@sessions/model/transcriptPages";
import { rewindSession as rewindProviderSession } from "@sessions/server/providers";
import * as sessionRegistry from "@sessions/server/state/registry";
import { loadSessionSnapshot, refreshSessionSnapshot } from "@sessions/server/state/snapshots";
import { broadcast } from "@workspace/server/events";
import { deleteOwnedSessions } from "@/server/managedSessions";
import { sharedMap } from "@/shared/server/processState";
import {
  completionResult,
  SessionExecution,
  SessionExecutionFinishedError,
  withTimeout,
} from "./sessionExecution";

export { getSessionDirectory } from "@sessions/server/providers";
export { releaseIdleConnection } from "../state/registry";

// A session's entry is its start while acquiring, then its live execution until it settles.
const executions = sharedMap<SessionExecution | Promise<SessionExecution>>("session-executions");

// Sessions whose owner runs work before their live execution exists remain waitable by ID.
const expectedCompletions = sharedMap<Promise<SessionCompletion>>("expected-session-completions");

/** Answer waits for a session with its owner's completion until a later execution replaces it. */
export function expectSessionCompletion(
  sessionId: string,
  completion: Promise<SessionCompletion>,
): void {
  expectedCompletions.set(sessionId, completion);
  // A managed Session may be deleted immediately after completion, before a
  // waiter attaches. Keep its exact result briefly so fast teardown cannot
  // become a misleading "session not found" result.
  const expire = () => {
    setTimeout(() => {
      if (expectedCompletions.get(sessionId) === completion) expectedCompletions.delete(sessionId);
    }, 5 * 60_000).unref();
  };
  void completion.then(expire, expire);
}

/** Monitor the announced, live, or latest persisted execution for each session ID. */
export function waitForSessions(
  sessionIds: readonly string[],
  timeoutMs?: number,
): Promise<SessionCompletion[]> {
  return Promise.all(sessionIds.map((sessionId) => waitForSession(sessionId, timeoutMs)));
}

async function waitForSession(sessionId: string, timeoutMs?: number): Promise<SessionCompletion> {
  const expected = expectedCompletions.get(sessionId);
  if (expected) {
    if (timeoutMs === undefined) return expected;
    return withTimeout(expected, timeoutMs, () => ({ status: "timed_out" }));
  }
  const execution = await currentSessionExecution(sessionId);
  if (execution) return execution.waitForCompletion(timeoutMs);
  return completionResult((await loadSessionSnapshot(sessionId)).messages);
}

/** Read the current canonical state, whether the session is live, starting, or persisted. */
export async function getSessionSnapshot(sessionId: string): Promise<SessionState> {
  const execution = await currentSessionExecution(sessionId);
  return execution ? execution.getSessionState() : loadSessionSnapshot(sessionId);
}

/** Whether the session has a live execution, including one still starting. */
export function isSessionRunning(sessionId: string): boolean {
  return executions.has(sessionId);
}

/** Answer at once, without waiting out a start. Nothing queues before the first turn opens. */
export function getSessionRuntimeStatus(sessionId: string) {
  const execution = executions.get(sessionId);
  return {
    running: execution !== undefined,
    queuedCount:
      execution instanceof SessionExecution ? execution.getSessionState().queuedMessages.length : 0,
  };
}

export async function cancelQueuedMessage(sessionId: string, clientId: string): Promise<boolean> {
  return (await currentSessionExecution(sessionId))?.cancelQueuedMessage(clientId) ?? false;
}

export async function steerQueuedMessage(sessionId: string, clientId: string): Promise<boolean> {
  return (await currentSessionExecution(sessionId))?.steerQueuedMessage(clientId) ?? false;
}

/** Stop the session's execution. One still starting opens its turn, then stops. */
export async function abortSession(sessionId: string): Promise<boolean> {
  const execution = await currentSessionExecution(sessionId);
  if (!execution) return false;
  await execution.abort();
  return true;
}

export async function answerSessionQuestion(
  sessionId: string,
  answer: SessionQuestionAnswer,
): Promise<boolean> {
  return (await currentSessionExecution(sessionId))?.answerQuestion(answer) ?? false;
}

/** Discard one root user turn and every later conversation event while preserving files. */
export async function rewindSession(sessionId: string, timestamp: string): Promise<SessionState> {
  if (isSessionRunning(sessionId)) throw new Error("Stop this session before rewinding it.");
  await sessionRegistry.releaseIdleConnection(sessionId);
  await rewindProviderSession(sessionId, timestamp);

  const snapshot = await refreshSessionSnapshot(sessionId);
  // The SDK's snapshot_rewind event is ephemeral and idle sessions have no
  // SessionExecution, so notify other browser clients through the shared plane.
  broadcast({ type: "session.touched", sessionId });
  return snapshot;
}

/** Filesystem observation refreshes artifact membership for active sessions. */
export async function refreshSessionArtifacts(sessionId: string): Promise<void> {
  const execution = await currentSessionExecution(sessionId);
  if (execution) execution.updateArtifacts(await listSessionArtifacts(sessionId));
}

/** Bring a subscriber current from its cursor, then forward live events until the
 *  execution ends. An idle session closes once its subscriber is current. */
export async function subscribeToSession(
  sessionId: string,
  send: (event: SessionSubscriptionEvent) => void,
  close: VoidFunction,
  after?: number,
): Promise<VoidFunction> {
  try {
    const execution = await currentSessionExecution(sessionId);
    if (execution) return execution.subscribe(send, close, after);
    const snapshot = await loadSessionSnapshot(sessionId);
    if (snapshot.revision === after) {
      // A cached snapshot keeps its revision while its artifacts are listed fresh.
      send({ type: "artifacts_changed", artifacts: snapshot.artifacts });
      send({ type: "resumed" });
    } else {
      send({ type: "snapshot", state: latestMessages(snapshot) });
    }
  } catch (error) {
    if (!(error instanceof SessionNotFoundError)) throw error;
    send({ type: "deleted", sessionId });
  }
  close();
  return () => {};
}

type MessageInput = SessionLaunch["message"];

/** What another feature tells a session: the display it keeps, the prompt its agent receives
 *  instead, and a key that collapses it into an equivalent queued message. */
export type SystemMessageInput = SessionSystemMessage & {
  prompt: string;
  coalesceKey?: string;
  immediate?: true;
};

type SessionCreationOptions = Omit<sessionRegistry.CreateSessionOptions, "model">;

/** Create a session through its required first message without subscribing. */
export function createSession(
  sessionId: string,
  message: MessageInput,
  options: SessionCreationOptions,
) {
  return deliver(sessionId, normalizeMessage(message), options);
}

/** Recreate a session through its first message while retaining its public ID. */
export async function recreateSession(
  sessionId: string,
  message: MessageInput,
  options: SessionCreationOptions,
) {
  await deleteSession(sessionId, { publish: false });
  await sessionRegistry.createSessionRecord(sessionId, { title: options.name });
  try {
    return await createSession(sessionId, message, options);
  } catch (error) {
    await deleteSession(sessionId);
    throw error;
  }
}

/** Delete a session, including one still starting or already gone, and the complete
 *  tree of managed sessions it owns. */
export async function deleteSession(
  sessionId: string,
  options?: { publish?: boolean },
): Promise<void> {
  await deleteOwnedSessions(sessionId);
  await (await currentSessionExecution(sessionId))?.remove();
  await sessionRegistry.deleteSessionResources(sessionId, options);
}

/** Deliver to an existing session without subscribing. */
export function deliverSessionMessage(sessionId: string, message: MessageInput) {
  return deliver(sessionId, normalizeMessage(message));
}

/** Deliver a system message to an existing session without subscribing. */
export function deliverSystemMessage(
  sessionId: string,
  { prompt, coalesceKey, immediate, ...content }: SystemMessageInput,
) {
  const clientId = crypto.randomUUID();
  return deliver(sessionId, { clientId, role: "system", content, prompt, coalesceKey, immediate });
}

async function deliver(
  sessionId: string,
  message: SessionMessage,
  create?: SessionCreationOptions,
) {
  let retriedFinishedExecution = false;
  let retriedStaleSession = false;

  for (;;) {
    try {
      const execution = await acquireSessionExecution(sessionId, message, create);
      const disposition = await execution.deliver(message);
      return {
        disposition,
        waitForCompletion: () => execution.waitForCompletion(),
      };
    } catch (error) {
      if (error instanceof SessionExecutionFinishedError && !retriedFinishedExecution) {
        retriedFinishedExecution = true;
        continue;
      }

      // A stale cached connection surfaces as a send failure after turn start evicts it and
      // finishes the execution. No client is subscribed to retry, so rebuild once on a fresh
      // resume while the cached snapshot stays valid.
      if (!retriedStaleSession && sessionRegistry.evictConnectionIfStale(sessionId, error)) {
        retriedStaleSession = true;
        continue;
      }

      throw error;
    }
  }
}

/** The live execution, once any start settles, so a session still starting reads as live
 *  rather than missing. A failed start belongs to its initiator. */
async function currentSessionExecution(sessionId: string): Promise<SessionExecution | undefined> {
  const entry = executions.get(sessionId);
  return entry instanceof Promise ? entry.catch(() => undefined) : entry;
}

/** Single-flight get-or-start. SessionExecution.deliver owns first-turn selection. */
async function acquireSessionExecution(
  sessionId: string,
  message: SessionMessage,
  create?: SessionCreationOptions,
): Promise<SessionExecution> {
  const existing = executions.get(sessionId);
  if (existing) return existing;

  const start = createExecutionForMessage(sessionId, message, create).catch((error: unknown) => {
    executions.delete(sessionId);
    throw error;
  });
  executions.set(sessionId, start);
  return start;
}

/** Hold a new execution as the session's entry until it settles. */
function holdExecution(
  sessionId: string,
  connection: SessionConnection,
  initialState?: Partial<SessionState>,
): SessionExecution {
  const execution = new SessionExecution(
    sessionId,
    connection,
    () => executions.delete(sessionId),
    initialState,
  );
  executions.set(sessionId, execution);
  return execution;
}

async function createExecutionForMessage(
  sessionId: string,
  message: SessionMessage,
  create?: SessionCreationOptions,
): Promise<SessionExecution> {
  if (create) {
    const model = message.role === "user" ? message.model : undefined;
    const created = await sessionRegistry.createSession(sessionId, {
      ...create,
      model,
    });
    return holdExecution(sessionId, created.connection, {
      ...(created.artifactPath ? { artifacts: await listSessionArtifacts(sessionId) } : {}),
      ...(model ? { model } : {}),
    });
  }

  // Rebuild history before taking the execution lease so a replay failure
  // cannot strand a session as active. Refresh configuration immediately after,
  // resuming with the snapshot's model so a provider needn't replay history for it.
  const snapshot = await loadSessionSnapshot(sessionId);
  const connection = await sessionRegistry.acquireConnection(sessionId, snapshot.model);
  const execution = holdExecution(sessionId, connection, snapshot);
  // This replacement is now the session's current execution. An expected
  // completion stays valid for existing waiters, but must no longer answer
  // future ID-based waits for an earlier execution.
  expectedCompletions.delete(sessionId);
  return execution;
}

function normalizeMessage(message: MessageInput): SessionMessage {
  return {
    clientId: message.clientId ?? crypto.randomUUID(),
    role: "user",
    content: message.content,
    attachments: message.attachments,
    model: message.model,
    immediate: message.immediate,
  } satisfies Extract<SessionMessage, { role: "user" }>;
}
