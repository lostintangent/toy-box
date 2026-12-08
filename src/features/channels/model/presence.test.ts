import { describe, expect, test } from "bun:test";
import { channelAgentPresence } from "./presence";

const working = { status: { state: "working", text: "Re-running perf gates" } } as const;
const waiting = {
  status: { state: "waiting", text: "Your feedback on HTTPS", wakeAt: "2026-10-03T22:00:00.000Z" },
} as const;

describe("channel agent presence", () => {
  test("a running agent is working, with the status it set", () => {
    expect(channelAgentPresence(working, true)).toEqual({
      state: "working",
      text: "Re-running perf gates",
    });
    expect(channelAgentPresence({}, true)).toEqual({ state: "working" });
  });

  test("an idle agent can still be waiting", () => {
    expect(channelAgentPresence(waiting, false)).toEqual({
      state: "waiting",
      text: "Your feedback on HTTPS",
      wakeAt: "2026-10-03T22:00:00.000Z",
    });
  });

  test("a working status without a running session is idle", () => {
    expect(channelAgentPresence(working, false)).toEqual({ state: "idle" });
    expect(channelAgentPresence({}, false)).toEqual({ state: "idle" });
  });

  test("an idle agent shows why its last run failed", () => {
    const failed = { status: { state: "error", text: "You've hit your 5-hour limit" } } as const;
    expect(channelAgentPresence(failed, false)).toEqual(failed.status);
    expect(channelAgentPresence(failed, true)).toEqual({ state: "working" });
  });

  test("running takes precedence over a waiting status", () => {
    expect(channelAgentPresence(waiting, true)).toEqual({ state: "working" });
  });
});
