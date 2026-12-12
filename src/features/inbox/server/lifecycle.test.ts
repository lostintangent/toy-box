import { expect, onTestFinished, spyOn, test } from "bun:test";
import { broadcast, subscribeWorkspaceEvents } from "@workspace/server/events";
import { openTestDatabase } from "@/server/testFixtures";
import * as sessionRuntime from "@sessions/server/runtime";
import type { SessionCompletion, SessionLaunch } from "@sessions/model";
import { getWorker, listWorkers, updateWorker } from "@workers/server";
import { WorkerDatabase } from "@workers/server/database";
import { detachManagedSession } from "@/server/managedSessions";
import { SMALL_JSON_MAX_BYTES } from "@/shared/smallJson";
import type { InboxEntry } from "../model";
import { deleteInboxEntry, dispatchInboxTask, listInboxEntries, sendToInbox } from "./index";

// Keep Inbox and Worker persistence real; control only the Session execution boundary.
async function openInbox() {
  const db = await openTestDatabase();
  const completion = Promise.withResolvers<SessionCompletion>();
  const createSession = spyOn(sessionRuntime, "createSession").mockImplementation(async () => ({
    disposition: "started",
    waitForCompletion: () => completion.promise,
  }));
  const deleteSession = spyOn(sessionRuntime, "deleteSession").mockImplementation(
    async (sessionId) => {
      await detachManagedSession(sessionId);
      broadcast({ type: "session.deleted", sessionId });
    },
  );
  /** Complete every launched run, including its retention. */
  async function finish(result: SessionCompletion = { status: "completed" }) {
    completion.resolve(result);
    await sessionRuntime.waitForSessions(createSession.mock.calls.map(([sessionId]) => sessionId));
  }
  onTestFinished(async () => {
    await finish();
    createSession.mockRestore();
    deleteSession.mockRestore();
  });
  return { db, createSession, finish };
}

test("configured tasks publish readable results and retain them until deletion", async () => {
  const { createSession, finish } = await openInbox();
  let announcedEntries: Promise<InboxEntry[]> = Promise.resolve([]);
  onTestFinished(
    subscribeWorkspaceEvents((event) => {
      if (event.type === "inbox.changed" || event.type === "session.deleted") {
        announcedEntries = listInboxEntries();
      }
    }),
  );
  const launch = {
    message: {
      content: "Research this",
      model: { provider: "copilot", name: "gpt-5", reasoningEffort: "high" },
      attachments: [{ mimeType: "image/png", base64: "aGVsbG8=" }],
    },
    location: { directory: "/repo", useWorktree: true },
  } satisfies SessionLaunch;
  const { sessionId } = await dispatchInboxTask(launch);
  const pending = {
    id: sessionId,
    createdAt: expect.any(String),
    kind: "pending",
  } satisfies InboxEntry;
  expect(await announcedEntries).toEqual([pending]);
  expect(createSession).toHaveBeenCalledWith(
    sessionId,
    launch.message,
    expect.objectContaining(launch.location),
  );

  const createdAt = (await findInboxEntry(sessionId))!.createdAt;
  await sendToInbox(sessionId, { message: "Report ready", artifact: "report.md" });
  const result = {
    id: sessionId,
    createdAt,
    kind: "result",
    message: "Report ready",
    artifact: "report.md",
  } satisfies InboxEntry;
  expect(await announcedEntries).toEqual([result]);
  await finish();
  expect(await listInboxEntries()).toEqual([result]);

  expect(await deleteInboxEntry(sessionId)).toBe(true);
  expect(await announcedEntries).toEqual([]);
  expect(await getWorker(sessionId, "inbox")).toBeNull();
});

test("clean completion without a result removes the entry and its Worker", async () => {
  const { finish } = await openInbox();
  await dispatchInboxTask({ message: { content: "Update files" } });
  await finish();
  expect(await listInboxEntries()).toEqual([]);
  expect(await listWorkers("inbox")).toEqual([]);
});

test("unsuccessful completion retains a visible error until a report replaces it", async () => {
  const { finish } = await openInbox();
  const { sessionId } = await dispatchInboxTask({ message: { content: "Try this" } });
  await finish({ status: "failed", error: "Provider rate limit exceeded" });
  expect(await findInboxEntry(sessionId)).toEqual({
    id: sessionId,
    createdAt: expect.any(String),
    kind: "error",
    error: expect.stringContaining("Provider rate limit exceeded"),
  });

  await sendToInbox(sessionId, { message: "Recovered result" });
  expect(await findInboxEntry(sessionId)).toEqual({
    id: sessionId,
    createdAt: expect.any(String),
    kind: "result",
    message: "Recovered result",
  });
});

test("a result reported during a run survives that run's failure", async () => {
  const { finish } = await openInbox();
  const { sessionId } = await dispatchInboxTask({ message: { content: "Report, then fail" } });
  await sendToInbox(sessionId, { message: "Keep this result" });
  await finish({ status: "failed", error: "Later failure" });
  expect(await findInboxEntry(sessionId)).toEqual({
    id: sessionId,
    createdAt: expect.any(String),
    kind: "result",
    message: "Keep this result",
  });
});

test("unreadable results survive completion and remain listable, repairable, and deletable", async () => {
  const { db, finish } = await openInbox();
  const store = new WorkerDatabase(db);
  for (const sessionId of ["valid", "oversized"]) {
    await store.create({
      type: "inbox",
      sessionId,
      createdAt: new Date(0).toISOString(),
      ephemeral: false,
    });
  }
  await sendToInbox("valid", { message: "Valid result" });
  const { sessionId } = await dispatchInboxTask({ message: { content: "Keep this result" } });
  const createdAt = (await findInboxEntry(sessionId))!.createdAt;
  const invalid = { message: 42, artifact: "../outside.md" };
  await updateWorker(sessionId, { metadata: invalid });
  const oversized = JSON.stringify({ message: "x".repeat(SMALL_JSON_MAX_BYTES) });
  await db`UPDATE workers SET metadata = ${oversized} WHERE session_id = 'oversized'`;
  await finish({ status: "failed", error: "Later failure" });

  const entries = await listInboxEntries();
  expect(entries).toHaveLength(3);
  expect(entries.find(({ id }) => id === "valid")).toMatchObject({
    kind: "result",
    message: "Valid result",
  });
  for (const id of [sessionId, "oversized"]) {
    expect(entries.find((entry) => entry.id === id)).toEqual({
      id,
      createdAt: expect.any(String),
      kind: "error",
      error: expect.any(String),
    });
  }
  expect((await getWorker(sessionId, "inbox"))?.metadata).toEqual(invalid);

  await sendToInbox(sessionId, { message: "Repaired result" });
  expect(await findInboxEntry(sessionId)).toEqual({
    id: sessionId,
    createdAt,
    kind: "result",
    message: "Repaired result",
  });
  expect(await deleteInboxEntry("oversized")).toBe(true);
  expect((await listInboxEntries()).map(({ id }) => id).sort()).toEqual(
    [sessionId, "valid"].sort(),
  );
});

test("startup failure retains a visible error until explicit deletion", async () => {
  const { createSession } = await openInbox();
  createSession.mockRejectedValue(new Error("Provider unavailable"));
  const log = spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());

  const { sessionId } = await dispatchInboxTask({ message: { content: "Try this" } });
  await sessionRuntime.waitForSessions([sessionId]);
  expect(await listInboxEntries()).toEqual([
    {
      id: sessionId,
      createdAt: expect.any(String),
      kind: "error",
      error: expect.stringContaining("Provider unavailable"),
    },
  ]);
  expect(await deleteInboxEntry(sessionId)).toBe(true);
  expect(await listInboxEntries()).toEqual([]);
});

test("Inbox lists its Workers in creation order and scopes reads and deletion to its ownership", async () => {
  const { db } = await openInbox();
  const store = new WorkerDatabase(db);
  for (const [sessionId, time] of [
    ["older", 1],
    ["newer", 2],
  ] as const) {
    await store.create({
      type: "inbox",
      sessionId,
      createdAt: new Date(time).toISOString(),
      ephemeral: false,
    });
  }
  await store.create({
    type: "app",
    sessionId: "other-owner",
    createdAt: new Date(3).toISOString(),
    appId: "app",
    ephemeral: false,
  });
  expect((await listInboxEntries()).map(({ id }) => id)).toEqual(["newer", "older"]);
  expect(await deleteInboxEntry("other-owner")).toBe(false);
  expect(await getWorker("other-owner", "app")).not.toBeNull();
});

test("a result for a missing entry is refused", async () => {
  await openInbox();
  await expect(sendToInbox("missing", { message: "Lost result" })).rejects.toThrow(
    "Worker not found.",
  );
});

async function findInboxEntry(sessionId: string): Promise<InboxEntry | undefined> {
  return (await listInboxEntries()).find(({ id }) => id === sessionId);
}
