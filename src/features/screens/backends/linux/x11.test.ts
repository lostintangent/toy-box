import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import type { ScreenList } from "../../model";
import { type CaptureEvent, type ScreenBackend, startScreenBackend } from "../../server/backend";
import { buildScreenBackend } from "../build";
import { cargo } from "./build";

const X11 =
  process.platform === "linux" && ["Xvfb", "xterm", "xev"].every((tool) => Bun.which(tool));
const CAPTURE = { width: 3840, height: 2400 };

let directory: string;
let backend: ScreenBackend;
const processes: Subprocess[] = [];
const events: CaptureEvent[] = [];
let main: number;
let other: number;

/** An Xvfb on a free display number, which it reports once it's ready. */
async function xvfb(size: string) {
  const server = Bun.spawn(
    ["Xvfb", "-displayfd", "1", "-screen", "0", `${size}x24`, "-nolisten", "tcp"],
    {
      stdout: "pipe",
      stderr: "ignore",
    },
  );
  processes.push(server);
  const reader = server.stdout.getReader();
  let output = "";
  while (!output.includes("\n")) output += new TextDecoder().decode((await reader.read()).value);
  reader.releaseLock();
  return { server, number: Number(output.trim()) };
}

function client(display: number, command: string[], env: Record<string, string> = {}) {
  processes.push(
    Bun.spawn(command, {
      env: { ...process.env, ...env, DISPLAY: `:${display}` },
      stdout: "ignore",
      stderr: "ignore",
    }),
  );
}

async function until<T>(
  find: () => T | undefined | Promise<T | undefined>,
  timeout = 5000,
): Promise<T> {
  for (const deadline = Date.now() + timeout; Date.now() < deadline; await Bun.sleep(50)) {
    const found = await find();
    if (found !== undefined) return found;
  }
  throw new Error("Timed out.");
}

const frames = (screenId: string) =>
  events.filter(
    (event): event is Extract<CaptureEvent, { type: "frame" }> =>
      event.type === "frame" && event.screenId === screenId,
  );

async function windowNamed(application: string) {
  return until(async () =>
    (await backend.list()).windows.find((window) => window.application === application),
  );
}

let otherServer: Subprocess;
beforeAll(async () => {
  if (!X11) return;
  directory = await mkdtemp(join(tmpdir(), "toy-box-screen-x11-"));
  ({ number: main } = await xvfb("1280x800"));
  ({ server: otherServer, number: other } = await xvfb("640x480"));
  client(
    main,
    [
      "xterm",
      "-u8",
      "-geometry",
      "80x24+40+40",
      "-e",
      "sh",
      "-c",
      `cat > ${join(directory, "typed")}`,
    ],
    {
      LC_ALL: "C.UTF-8",
    },
  );
  client(main, [
    "sh",
    "-c",
    `exec stdbuf -oL xev -geometry 300x200+700+40 > ${join(directory, "xev")}`,
  ]);
  backend = await startScreenBackend(
    (event) => events.push(event),
    (error) => {
      throw error;
    },
    { executable: await buildScreenBackend(directory), env: process.env },
  );
}, 300_000);

afterAll(async () => {
  if (!X11) return;
  await backend.close();
  for (const child of processes) child.kill();
  await rm(directory, { recursive: true, force: true });
});

// They include the macOS backend's `--verify` cases, checked against a per-pixel oracle.
test.skipIf(process.platform !== "linux")(
  "the Rust backend's unit tests pass",
  () => {
    const tests = Bun.spawnSync(cargo("test"));
    if (!tests.success) throw new Error(`${tests.stdout.toString()}${tests.stderr.toString()}`);
  },
  300_000,
);

test.skipIf(!X11)(
  "lists every display, and sends a full frame then only what changed",
  async () => {
    const list: ScreenList = await backend.list();
    const display = `x11:${main}:display:screen`;
    expect(list.displays).toEqual(
      expect.arrayContaining([
        { id: display, title: `Display :${main}` },
        { id: `x11:${other}:display:screen`, title: `Display :${other}` },
      ]),
    );
    const terminal = await windowNamed("XTerm");
    expect(terminal.id).toMatch(new RegExp(`^x11:${main}:window:\\d+:\\d+:\\d+$`));

    expect(await backend.start(display, CAPTURE)).toBe(`Display :${main}`);
    const [first] = await until(() => (frames(display).length ? frames(display) : undefined));
    expect(first).toMatchObject({ width: 1280, height: 800 });
    expect(first!.region).toBeUndefined();
    expect(events).toContainEqual({ type: "state", screenId: display, status: "live" });
    await Bun.sleep(500);
    expect(frames(display)).toHaveLength(1);

    await backend.start(terminal.id, CAPTURE);
    await until(() => frames(terminal.id)[0]);
    await backend.focus(terminal.id);
    await backend.input(terminal.id, [{ type: "text", text: "x" }]);
    const region = await until(() => frames(display).find((frame) => frame.region));
    expect(region.region!.width * region.region!.height).toBeLessThan(1280 * 800 * 0.4);

    await backend.resize(display, { width: 960, height: 960 });
    const fitted = await until(() => frames(display).find((frame) => frame.width === 960));
    expect(fitted).toMatchObject({ width: 960, height: 600 });
    expect(fitted.region).toBeUndefined();
  },
  30_000,
);

test.skipIf(!X11)(
  "types text, including characters the keymap lacks, and clicks the focused window",
  async () => {
    const terminal = await windowNamed("XTerm");
    await backend.focus(terminal.id);
    await backend.input(terminal.id, [
      { type: "text", text: "Grüße €😀" },
      { type: "key", code: "Enter", down: true },
      { type: "key", code: "Enter", down: false },
    ]);
    expect(
      await until(
        async () => (await readFile(join(directory, "typed"), "utf8")).match(/Grüße €😀\n/)?.[0],
      ),
    ).toBe("Grüße €😀\n");

    const tester = await windowNamed("xev");
    await backend.start(tester.id, CAPTURE);
    await expect(
      backend.input(tester.id, [{ type: "key", code: "KeyA", down: true }]),
    ).rejects.toThrow("lost focus");
    await backend.focus(tester.id);
    await backend.input(tester.id, [
      { type: "pointer", x: 0.5, y: 0.5, phase: "down", button: 0 },
      { type: "pointer", x: 0.5, y: 0.5, phase: "up", button: 0 },
      { type: "key", code: "KeyA", down: true },
      // X scrolls in wheel clicks, so pixels add up into them.
      { type: "scroll", x: 0.5, y: 0.5, dx: 0, dy: 120 },
      { type: "scroll", x: 0.5, y: 0.5, dx: -60, dy: 0 },
    ]);
    await backend.releaseInput();
    // xev logs each event as a block of lines, such as "KeyPress event, ..." then its details.
    const logged = async (kind: string, detail: string) =>
      (await readFile(join(directory, "xev"), "utf8"))
        .split("\n\n")
        .filter((event) => event.startsWith(kind) && event.includes(detail)).length;
    await until(async () => ((await logged("KeyRelease", "keycode 38 ")) ? true : undefined));
    expect(await logged("ButtonPress", "button 1,")).toBe(1);
    expect(await logged("ButtonRelease", "button 1,")).toBe(1);
    expect(await logged("KeyPress", "keycode 38 ")).toBe(1);
    expect(await logged("ButtonPress", "button 5,")).toBe(2);
    expect(await logged("ButtonPress", "button 6,")).toBe(1);
  },
  30_000,
);

test.skipIf(!X11)(
  "joining and resizing a capture while its window redraws keeps it live",
  async () => {
    // A terminal scrolling without pause, as a page does mid-scroll.
    const title = "Screens motion";
    client(main, [
      "xterm",
      "-T",
      title,
      "-geometry",
      "90x36+400+200",
      "-e",
      "sh",
      "-c",
      "while :; do date +%N; done",
    ]);
    const window = await until(async () =>
      (await backend.list()).windows.find((window) => window.title === title),
    );
    // Viewer sizes rarely divide a window evenly, which leaves scaled edges a hair past it.
    await backend.start(window.id, { width: 377, height: 211 });
    for (const width of [301, 433, 257, 389, 211]) {
      await Bun.sleep(250);
      await backend.resize(window.id, { width, height: Math.round(width * 0.61) });
    }
    await Bun.sleep(500);
    expect(
      events.filter((event) => event.screenId === window.id && event.type === "state"),
    ).toEqual([{ type: "state", screenId: window.id, status: "live" }]);
    expect(frames(window.id).filter((frame) => frame.region).length).toBeGreaterThan(10);
  },
  30_000,
);

test.skipIf(!X11)(
  "a display going away ends only its own captures",
  async () => {
    const display = `x11:${main}:display:screen`;
    const gone = `x11:${other}:display:screen`;
    await backend.start(gone, CAPTURE);
    await until(() => frames(gone)[0]);
    otherServer.kill();
    expect(
      await until(() =>
        events.find(
          (event) => event.screenId === gone && event.type === "state" && event.status === "ended",
        ),
      ),
    ).toBeTruthy();
    const sent = frames(display).length;
    client(main, ["xsetroot", "-solid", "#336699"]);
    await until(() => (frames(display).length > sent ? true : undefined));
    expect((await backend.list()).displays.map((screen) => screen.id)).not.toContain(gone);
  },
  30_000,
);

test.skipIf(!X11 || !Bun.which("twm"))(
  "lists the apps a reparenting window manager frames, not its frames",
  async () => {
    // twm frames each app without listing them in `_NET_CLIENT_LIST`, as WSLg's window manager does.
    const { number } = await xvfb("640x480");
    client(number, ["twm"]);
    client(number, ["xterm", "-T", "Framed", "-geometry", "40x10+20+20", "-e", "cat"]);
    const xprop = ["xprop", "-display", `:${number}`, "-name", "Framed", "WM_STATE"];
    await until(() => Bun.spawnSync(xprop).stdout.toString().includes("Normal") || undefined);
    const windows = (await backend.list()).windows.filter((window) =>
      window.id.startsWith(`x11:${number}:`),
    );
    expect(windows).toEqual([expect.objectContaining({ title: "Framed", application: "XTerm" })]);
    await backend.start(windows[0]!.id, CAPTURE);
    await until(() => frames(windows[0]!.id)[0]);
  },
  30_000,
);
