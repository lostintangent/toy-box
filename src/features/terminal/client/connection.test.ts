import { expect, test } from "bun:test";
import { installFakeSockets } from "@/shared/testFixtures";
import { TerminalConnection } from "./connection";

const encode = (text: string) => new TextEncoder().encode(text).buffer;
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

test("sends input typed before the first shell is ready once ready arrives", () => {
  const { socket, connection, events, ready } = createHarness();
  connection.resize(80, 24);
  connection.open();
  connection.send("l");
  connection.send("s\r");

  socket().accept();
  expect(socket().sent).toEqual([]);

  ready(false);
  expect(socket().sent).toEqual(["ls\r"]);
  expect(events).toEqual([{ type: "reset", size: { cols: 80, rows: 24 } }]);
});

test("skips duplicate resizes and names sizes measured while down in the next URL", () => {
  const { socket, connection, events, runTimers, ready, replay } = createHarness();
  connection.resize(80, 24);
  connection.open();
  expect(socket().url.searchParams.get("cols")).toBe("80");
  expect(socket().url.searchParams.get("rows")).toBe("24");

  socket().accept();
  ready(false);
  connection.resize(80, 24);
  expect(socket().sent).toEqual([]);

  connection.resize(100, 30);
  connection.resize(100, 30);
  expect(socket().sent).toEqual([{ type: "resize", cols: 100, rows: 30 }]);

  // An in-band resync keeps xterm's current grid and sends no duplicate resize.
  ready(true);
  replay("screen");
  expect(events.at(-2)).toEqual({ type: "reset", size: undefined });
  expect(socket().sent).toEqual([{ type: "resize", cols: 100, rows: 30 }]);

  // A resize while down goes in the next URL, and one during the handshake waits for the replay.
  socket().drop();
  connection.resize(120, 40);
  runTimers();
  expect(socket().url.searchParams.get("cols")).toBe("120");
  expect(socket().url.searchParams.get("rows")).toBe("40");

  socket().accept();
  ready(true);
  connection.resize(90, 25);
  expect(socket().sent).toEqual([]);

  replay("resumed");
  expect(socket().sent).toEqual([{ type: "resize", cols: 90, rows: 25 }]);
});

test("discards typeahead on a replacement shell, and sends it after a resumed replay", () => {
  const { socket, connection, events, ready, replay } = createHarness();
  connection.resize(80, 24);
  connection.open();
  socket().accept();
  ready(false);

  // Reconnect into a resumed shell: screen resets only as the replay arrives, then input flushes.
  socket().drop();
  connection.send("x");
  socket().accept();
  ready(true);
  expect(socket().sent).toEqual([]);
  expect(events).toEqual([{ type: "reset", size: { cols: 80, rows: 24 } }]);

  replay("screen");
  expect(events).toEqual([
    { type: "reset", size: { cols: 80, rows: 24 } },
    { type: "reset", size: { cols: 80, rows: 24 } },
    { type: "data", text: "screen" },
  ]);
  expect(socket().sent).toEqual(["x"]);

  // Reconnect into a replacement shell: held input is discarded and the screen clears.
  socket().drop();
  connection.send(":wq\r");
  socket().accept();
  ready(false);
  expect(socket().sent).toEqual([]);
  expect(events.at(-1)).toEqual({ type: "reset", size: { cols: 80, rows: 24 } });
});

test("stays closed after another tab replaces its socket", () => {
  const { sockets, socket, connection, runTimers, ready } = createHarness();
  connection.open();
  socket().accept();
  ready(false);

  socket().drop(4000);
  runTimers();

  expect(sockets).toHaveLength(1);
});

test("drops held input when closed", () => {
  const { socket, connection, ready } = createHarness();
  connection.open();
  connection.send("make\r");
  connection.close();

  connection.open();
  socket().accept();
  ready(false);

  expect(socket().sent).toEqual([]);
});

function createHarness() {
  const fake = installFakeSockets();
  const events: unknown[] = [];
  const connection = new TerminalConnection({
    onData: (data) => events.push({ type: "data", text: decode(data) }),
    onReset: (size) => events.push({ type: "reset", size }),
    onResize: (cols, rows) => events.push({ type: "resize", cols, rows }),
    onExit: () => events.push({ type: "exit" }),
    onClose: () => {},
  });

  return {
    ...fake,
    events,
    connection,
    ready: (resumed: boolean) => fake.socket().receive(JSON.stringify({ type: "ready", resumed })),
    replay: (text: string) => fake.socket().receive(encode(text)),
  };
}
