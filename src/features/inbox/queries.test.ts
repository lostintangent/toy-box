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
  expect(sortInboxEntries([older, newer], {}, new Set())).toEqual([newer, older]);
  const activities = { older: { status: "running" as const, since: 1 } };

  expect(sortInboxEntries([newer, older], activities, new Set()).map(({ id }) => id)).toEqual([
    "older",
    "newer",
  ]);
});

test("admitted Workers keep entries active before a Session starts, even after publication", () => {
  expect(isInboxTaskRunning(undefined, true)).toBe(true);
  const published = { ...older, kind: "result", message: "Already reported" } satisfies InboxEntry;
  expect(sortInboxEntries([newer, published], {}, new Set([older.id]))).toEqual([published, newer]);
  expect(isInboxTaskRunning(undefined, false)).toBe(false);
});
