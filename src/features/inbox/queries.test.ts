import { expect, test } from "bun:test";
import type { Automation } from "@automations/model";
import type { ChannelCatalogEntry } from "@channels/model";
import { createSessionPane } from "@sessions/model/panes";
import type { InboxEntry } from "./model";
import { inboxAttention, listInbox } from "./queries";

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
const run = { automation: { id: "run" } as Automation, createdAt: "2026-01-03T00:00:00.000Z" };

function channel(id: string, updatedAt: string, inbox: object[], group: string | null = null) {
  return { id, updatedAt, inbox, group } as ChannelCatalogEntry;
}

function list(input: Partial<Parameters<typeof listInbox>[0]>) {
  return listInbox({ channels: [], entries: [], runs: [], activities: {}, admitted: [], ...input });
}

const attention = (input: Partial<Parameters<typeof listInbox>[0]>) => inboxAttention(list(input));

const workIds = (input: Partial<Parameters<typeof listInbox>[0]>) =>
  list(input).work.map(({ id }) => id);

test("work waits, then runs, then lists newest first", () => {
  expect(workIds({ entries: [older, newer] })).toEqual(["newer", "older"]);
  const newest = { ...newer, id: "newest", createdAt: "2026-01-03T00:00:00.000Z" };
  const activities = {
    older: { status: "waiting" as const, since: 1 },
    newer: { status: "running" as const, since: 1 },
  };
  expect(workIds({ entries: [newest, newer, older], activities })).toEqual([
    "older",
    "newer",
    "newest",
  ]);
});

test("admitted Workers keep tasks running before a Session starts, even after publication", () => {
  const published = { ...older, kind: "result", message: "Already reported" } satisfies InboxEntry;
  expect(list({ entries: [newer, published], admitted: [older.id] }).work).toMatchObject([
    { id: "older", status: "running" },
    { id: "newer", status: undefined },
  ]);
});

test("an automation run is listed while it needs you or the Inbox links it", () => {
  expect(workIds({ entries: [newer], runs: [run] })).toEqual(["newer"]);
  const unread = { run: { status: "unread" as const } };
  expect(workIds({ entries: [newer], runs: [run], activities: unread })).toEqual(["run", "newer"]);
  expect(workIds({ runs: [run], linked: createSessionPane("run").id })).toEqual(["run"]);
});

test("channels with messages for you are listed, those that need you first", () => {
  const channels = [
    channel("quiet", "2026-01-04T00:00:00.000Z", []),
    channel("news", "2026-01-03T00:00:00.000Z", [{}]),
    channel("asks", "2026-01-01T00:00:00.000Z", [{}, { request: true }]),
    channel("older", "2026-01-02T00:00:00.000Z", [{}]),
    channel("archived", "2026-01-05T00:00:00.000Z", [{ request: true }], "archived"),
  ];
  expect(list({ channels }).channels.map(({ channel, status }) => [channel.id, status])).toEqual([
    ["asks", "waiting"],
    ["news", "unread"],
    ["older", "unread"],
  ]);
  const selected = list({ channels, selected: "quiet" }).channels;
  expect(selected.map(({ channel }) => channel.id)).toContain("quiet");
});

test("attention counts what's listed and waits or is unread, and leads with waiting", () => {
  const activities = {
    older: { status: "running" as const, since: 1 },
    run: { status: "unread" as const },
  };
  const all = { channels: [channel("news", older.createdAt, [{}])], entries: [older], runs: [run] };
  expect(attention({ ...all, activities })).toEqual({ status: "unread", count: 2 });
  const waiting = { ...activities, older: { status: "waiting" as const, since: 1 } };
  expect(attention({ ...all, activities: waiting })).toEqual({ status: "waiting", count: 3 });
  const linked = createSessionPane("run").id;
  expect(attention({ runs: [run], linked })).toEqual({ status: undefined, count: 0 });
});
