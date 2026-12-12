import { expect, test } from "bun:test";
import type { FrameSize, ScreenFrame, ScreenStatus } from "../model";
import type { ScreenServerMessage } from "../model/protocol";
import type { CaptureEvent, ScreenBackend } from "./backend";
import { ScreenRuntime } from "./runtime";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const PANE: FrameSize = { width: 800, height: 600 };

/** A runtime over a scripted backend, with viewers that record what they receive. */
function setup() {
  const calls: string[] = [];
  /** The size each start and resize gave the backend. */
  const sizes: string[] = [];
  const unavailable = new Set<string>();
  let launches = 0;
  let opening = Promise.resolve();
  let emit: (event: CaptureEvent, packet: Uint8Array) => void = () => {};
  // The runtime forwards each frame's packet unchanged, so viewers identify frames by packet.
  const frames = new Map<Uint8Array, ScreenFrame>();

  const record = (method: string) => async () => {
    calls.push(method);
  };
  const backend: ScreenBackend = {
    list: async () => ({ displays: [], windows: [] }),
    thumbnail: async () => new Uint8Array(),
    async start(screenId, { width, height }) {
      calls.push("start");
      sizes.push(`start ${width}x${height}`);
      await opening;
      if (unavailable.has(screenId)) throw new Error("Screen is unavailable.");
      return "Test window";
    },
    async resize(_, { width, height }) {
      sizes.push(`resize ${width}x${height}`);
    },
    stop: record("stop"),
    focus: record("focus"),
    input: record("input"),
    releaseInput: record("releaseInput"),
    close: record("close"),
  };
  const runtime = new ScreenRuntime(async (onEvent) => {
    launches++;
    emit = onEvent;
    return backend;
  });

  return {
    runtime,
    unavailable,
    calls,
    sizes,
    launches: () => launches,
    holdOpening(until: Promise<void>) {
      opening = until;
    },
    state(status: ScreenStatus, reason?: string) {
      emit({ type: "state", screenId: "window", status, reason }, new Uint8Array());
    },
    frame(sequence: number, region?: ScreenFrame["region"]) {
      const frame = { sequence, width: 4, height: 4, region };
      const packet = new Uint8Array();
      frames.set(packet, frame);
      emit({ type: "frame", screenId: "window", ...frame }, packet);
    },
    /** Attaches a viewer that records what it receives, and can act as the attached viewer. */
    async view(screenId = "window", size?: FrameSize) {
      const received = {
        frames: [] as ScreenFrame[],
        states: [] as Extract<ScreenServerMessage, { type: "state" }>[],
        closed: false,
        hasControl: () => received.states.at(-1)?.hasControl ?? false,
      };
      const viewer = runtime.attach(
        screenId,
        {
          send(data) {
            if (typeof data === "string") received.states.push(JSON.parse(data));
            else received.frames.push(frames.get(data)!);
          },
          close() {
            received.closed = true;
          },
        },
        size,
      );
      await settle();
      return Object.assign(received, viewer);
    },
  };
}

test("viewers of one screen share a capture that opens once", async () => {
  const f = setup();
  const gate = Promise.withResolvers<void>();
  f.holdOpening(gate.promise);
  const [a, b] = [await f.view(), await f.view()];
  expect([a.states, b.states]).toEqual([[], []]);
  gate.resolve();
  await settle();
  expect(f.calls).toEqual(["start"]);
  for (const viewer of [a, b])
    expect(viewer.states).toEqual([
      { type: "state", title: "Test window", status: "live", hasControl: false },
    ]);
});

test("a screen that can't open tells its viewers why and closes them", async () => {
  const f = setup();
  f.unavailable.add("missing");
  const viewer = await f.view("missing");
  expect(viewer.states).toEqual([
    { type: "state", status: "ended", reason: "Screen is unavailable.", hasControl: false },
  ]);
  expect(viewer.closed).toBe(true);
});

test("the last viewer to leave stops the capture, and the next viewer reopens it", async () => {
  const f = setup();
  const [a, b] = [await f.view(), await f.view()];
  a.detach();
  await settle();
  expect(f.calls).toEqual(["start"]);
  b.detach();
  await f.view();
  expect(f.calls).toEqual(["start", "stop", "start"]);
});

test("a viewer that leaves while its screen opens gets nothing, and the capture stops once open", async () => {
  const f = setup();
  const gate = Promise.withResolvers<void>();
  f.holdOpening(gate.promise);
  const viewer = await f.view();
  viewer.detach();
  gate.resolve();
  await settle();
  expect(viewer.states).toEqual([]);
  expect(f.calls).toEqual(["start", "stop"]);
});

test("a screen that ends tells its viewers why, and a later viewer resolves its ID again", async () => {
  const f = setup();
  const viewer = await f.view();
  f.state("ended", "Window closed.");
  expect(viewer.states.at(-1)).toMatchObject({ status: "ended", reason: "Window closed." });
  expect(viewer.closed).toBe(true);
  f.unavailable.add("window");
  const later = await f.view();
  expect(later.states.at(-1)?.status).toBe("ended");
  expect(later.closed).toBe(true);
  expect(f.calls.filter((method) => method === "start")).toHaveLength(2);
});

test("a capture fits its largest viewer in each dimension, up to the frame cap", async () => {
  const f = setup();
  const pane = await f.view("window", PANE);
  const phone = await f.view("window", { width: 1200, height: 2600 });
  pane.resize({ width: 9000, height: 900 });
  await settle();
  phone.detach();
  await settle();
  expect(f.sizes).toEqual([
    "start 800x600",
    "resize 1200x2400",
    "resize 3840x2400",
    "resize 3840x900",
  ]);
});

test("a viewer that joins while its screen opens resizes it after the start", async () => {
  const f = setup();
  f.holdOpening(new Promise(() => {}));
  await f.view("window", PANE);
  await f.view("window", { width: 1600, height: 1000 });
  expect(f.sizes).toEqual(["start 800x600", "resize 1600x1000"]);
});

test("viewers without a size count only while no viewer has one", async () => {
  const f = setup();
  await f.view();
  const phone = await f.view("window", PANE);
  await f.view();
  phone.detach();
  await settle();
  expect(f.sizes).toEqual(["start 3840x2400", "resize 800x600", "resize 3840x2400"]);
});

test("slow viewers skip superseded frames without holding back others", async () => {
  const f = setup();
  const fast = await f.view();
  const slow = await f.view();
  f.frame(1);
  for (let sequence = 2; sequence <= 10; sequence++) {
    fast.acknowledge(sequence - 1);
    f.frame(sequence);
  }
  expect(fast.frames.map((frame) => frame.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(slow.frames.map((frame) => frame.sequence)).toEqual([1, 2, 3]);
  slow.acknowledge(1);
  expect(slow.frames.map((frame) => frame.sequence)).toEqual([1, 2, 3, 10]);
});

test("a viewer that joins or falls behind gets the full frame before the newest region", async () => {
  const f = setup();
  const slow = await f.view();
  f.frame(1);
  const region = { x: 0, y: 0, width: 2, height: 2 };
  for (let sequence = 2; sequence <= 5; sequence++) f.frame(sequence, region);
  const joined = await f.view();
  expect(joined.frames.map((frame) => frame.sequence)).toEqual([1, 5]);
  f.frame(6);
  f.frame(7, region);
  f.frame(8, { ...region, width: 0, height: 0 });
  slow.acknowledge(2);
  expect(slow.frames.map((frame) => frame.sequence)).toEqual([1, 2, 3, 6, 8]);
  expect(slow.frames.at(-1)?.region).toEqual({ ...region, width: 0, height: 0 });
});

test("taking control fences the previous controller's input, and only tells the viewers it moves between", async () => {
  const f = setup();
  const [a, b, bystander] = [await f.view(), await f.view(), await f.view()];
  await a.takeControl();
  const fenced = a.input([]).catch((error: Error) => error);
  await b.takeControl();
  expect(await fenced).toBeInstanceOf(Error);
  expect([a.hasControl(), b.hasControl()]).toEqual([false, true]);
  await b.input([{ type: "key", code: "ShiftLeft", down: true }]);
  await b.releaseControl();
  expect([a.hasControl(), b.hasControl()]).toEqual([false, false]);
  expect(f.calls.at(-1)).toBe("releaseInput");
  expect(bystander.states).toHaveLength(1);
});

test("pausing a screen releases control", async () => {
  const f = setup();
  const viewer = await f.view();
  await viewer.takeControl();
  expect(viewer.hasControl()).toBe(true);
  f.state("paused", "Unlock the host.");
  expect(viewer.hasControl()).toBe(false);
  await settle();
  expect(f.calls.at(-1)).toBe("releaseInput");
});

test("closing for a restart lets go of the backend and reconnects viewers to a new one", async () => {
  const f = setup();
  const viewer = await f.view();
  await f.runtime.dispose();
  // Its screen didn't end, so the viewer reconnects.
  expect(viewer.closed).toBe(true);
  expect(viewer.states.map((state) => state.status)).toEqual(["live"]);
  expect(f.calls).toEqual(["start", "close"]);
  const reconnected = await f.view();
  expect(reconnected.states.at(-1)?.status).toBe("live");
  expect(f.launches()).toBe(2);
  expect(f.calls).toEqual(["start", "close", "start"]);
});
