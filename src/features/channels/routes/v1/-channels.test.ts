import { expect, onTestFinished, test } from "bun:test";
import type { AnyRoute } from "@tanstack/react-router";
import { releaseChannelEvents } from "@channels/server/eventLog";
import { getChannelCatalog } from "@channels/server/stream";
import { channelAgent, createStoredChannel, openChannel } from "@channels/server/testFixtures";
import { deleteSessionActivity } from "@sessions/server/state/activity";
import { invokeRoute } from "@/server/testFixtures";
import { Route as CatalogRoute } from "./channels.index";
import { Route as BookmarkRoute } from "./channels/$channelId.bookmarks.$sequence";
import { Route as MemberRoute } from "./channels/$channelId.members.$agentId";
import { Route as MessagesRoute } from "./channels/$channelId.messages";

type Params = Record<string, string>;

function call(route: AnyRoute, params: Params, init?: RequestInit, query = "") {
  return invokeRoute(
    route,
    new Request(`http://toy-box.test/api/v1/channels${query}`, init),
    params,
  );
}

async function firstEvent(response: Response): Promise<unknown> {
  const reader = response.body!.getReader();
  onTestFinished(() => reader.cancel());
  const decoder = new TextDecoder();
  while (true) {
    const { value, done } = await reader.read();
    if (done) throw new Error("The stream closed before its first event.");
    const data = decoder
      .decode(value)
      .split("\n")
      .find((line) => line.startsWith("data: "));
    if (data) return JSON.parse(data.slice(6));
  }
}

test("the catalog answers JSON, or a stream that opens with the same JSON when asked", async () => {
  await openChannel();
  const response = await call(CatalogRoute, {});
  expect(response.headers.get("Vary")).toBe("Accept");
  const catalog = await response.json();
  expect(catalog).toEqual(await getChannelCatalog());

  const stream = await call(CatalogRoute, {}, { headers: { Accept: "text/event-stream" } });
  expect(stream.headers.get("Content-Type")).toStartWith("text/event-stream");
  expect(stream.headers.get("Vary")).toBe("Accept");
  expect(await firstEvent(stream)).toEqual({ type: "snapshot", catalog });
});

test("a history cursor and a bookmarked sequence must be positive integers", async () => {
  const { channel } = await openChannel();
  const params = { channelId: channel.id };
  const rows = [
    ...["", "0", "-1", "1.5", "bad"].map((before) =>
      call(MessagesRoute, params, {}, `?before=${before}`),
    ),
    ...["0", "-1", "1.5", "bad"].map((sequence) =>
      call(BookmarkRoute, { ...params, sequence }, { method: "PUT" }),
    ),
  ];
  for (const response of await Promise.all(rows)) expect(response.status).toBe(400);
});

test("a member is reached only through its own Channel, so the lead never is", async () => {
  const { channel, channels } = await openChannel();
  const other = await createStoredChannel(channels, {
    name: "Elsewhere",
    model: { provider: "copilot", name: "gpt-5.5" },
  });
  const { member } = await channels.createMember(channelAgent(channel.id, "builder", "Builder"));
  onTestFinished(() => {
    releaseChannelEvents(other.id);
    deleteSessionActivity(member.id);
  });
  const edit = {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role: "X" }),
  };
  for (const params of [
    { channelId: channel.id, agentId: channel.id },
    { channelId: other.id, agentId: member.id },
  ])
    for (const init of [edit, { method: "DELETE" }])
      expect((await call(MemberRoute, params, init)).status).toBe(404);
});
