import { expect, test } from "bun:test";
import type { InboxEntry } from "./model";
import { isInboxTaskRunning, sortInboxEntries } from "./queries";

const older = {
  id: "older",
  createdAt: "2026-01-01T00:00:00.000Z",
  kind: "pending",
} satisfies InboxEntry;
const newer = {
  id: "newer",
  createdAt: "2026-01-02T00:00:00.000Z",
  kind: "pending",
} satisfies InboxEntry;

test("Inbox entries order running work before recency", () => {
  expect(sortInboxEntries([older, newer], {}, [])).toEqual([newer, older]);
  const activities = { older: { status: "running" as const, since: 1 } };

  expect(sortInboxEntries([newer, older], activities, []).map(({ id }) => id)).toEqual([
    "older",
    "newer",
  ]);
});

test("admitted Workers keep entries active before a Session starts, even after publication", () => {
  const workers = [
    {
      type: "inbox" as const,
      sessionId: older.id,
      createdAt: older.createdAt,
      ephemeral: false as const,
    },
  ];
  expect(isInboxTaskRunning(undefined, workers, older.id)).toBe(true);
  const published = { ...older, kind: "result", message: "Already reported" } satisfies InboxEntry;
  expect(sortInboxEntries([newer, published], {}, workers)).toEqual([published, newer]);
  expect(isInboxTaskRunning(undefined, [], older.id)).toBe(false);
});
