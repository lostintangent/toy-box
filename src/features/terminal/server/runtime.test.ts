import { describe, expect, onTestFinished, spyOn, test } from "bun:test";
import { Terminal } from "thrush";
import type { TerminalServerMessage } from "../model/protocol";
import { TerminalRuntime } from "./runtime";

type TerminalPeer = Parameters<TerminalRuntime["attach"]>[0];

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

class FakeServerSocket {
  public readonly websocket: { readyState: number } = { readyState: WebSocket.OPEN };
  public controlMessages: TerminalServerMessage[] = [];
  public outputChunks: Uint8Array[] = [];
  public closeEvents: Array<{ code?: number; reason?: string }> = [];

  public bufferedAmount = 0;

  send(payload: string | Uint8Array) {
    if (typeof payload === "string") {
      this.controlMessages.push(JSON.parse(payload) as TerminalServerMessage);
      return;
    }

    this.outputChunks.push(payload);
  }

  close(code?: number, reason?: string) {
    this.closeEvents.push({ code, reason });
    this.websocket.readyState = WebSocket.CLOSED;
  }

  outputText() {
    return this.outputChunks.map((chunk) => textDecoder.decode(chunk)).join("");
  }
}

class FakePTYProcess {
  public resizes: Array<{ cols: number; rows: number }> = [];
  public writes: Array<string | Uint8Array> = [];
  public terminalClosed = false;
  public killed = false;
  /** A shell that outlives being closed. */
  public lingers = false;
  public exited: Promise<number>;

  private resolveExited!: (code: number) => void;

  public terminal = {
    write: (data: string | Uint8Array) => {
      this.writes.push(data);
    },
    resize: (cols: number, rows: number) => {
      this.resizes.push({ cols, rows });
    },
    close: () => {
      this.terminalClosed = true;
    },
  };

  constructor(private readonly onData: (data: Uint8Array) => void) {
    this.exited = new Promise<number>((resolve) => {
      this.resolveExited = resolve;
    });
  }

  kill() {
    this.killed = true;
    if (!this.lingers) this.resolveExit();
  }

  emitOutput(text: string) {
    this.onData(textEncoder.encode(text));
  }

  resolveExit(code = 0) {
    this.resolveExited(code);
  }
}

function toTerminalPeer(ws: FakeServerSocket): TerminalPeer {
  return ws as unknown as TerminalPeer;
}

function createHarness({ idleTimeoutMs = 200 } = {}) {
  const processes: FakePTYProcess[] = [];
  const manager = new TerminalRuntime({
    idleTimeoutMs,
    spawnProcess: (request) => {
      const proc = new FakePTYProcess(request.onData);
      processes.push(proc);
      return proc;
    },
  });

  onTestFinished(() => manager.dispose());

  return {
    manager,
    processes,
    createWs: () => new FakeServerSocket(),
  };
}

/** The replay of a fresh terminal that wrote `output`, as a resuming socket receives it. */
function replayOf(output: string, cols = DEFAULT_COLS, rows = DEFAULT_ROWS) {
  const terminal = new Terminal(cols, rows);
  terminal.write(textEncoder.encode(output));
  const replay = textDecoder.decode(terminal.replay());
  terminal.dispose();
  return replay;
}

/** What a socket was sent since `send` was spied on, in order, with output decoded. */
function sentMessages(send: { mock: { calls: Array<[string | Uint8Array]> } }) {
  return send.mock.calls.map(([payload]) =>
    typeof payload === "string" ? JSON.parse(payload) : textDecoder.decode(payload),
  );
}

function initClient(
  manager: TerminalRuntime,
  ws: FakeServerSocket,
  cols = DEFAULT_COLS,
  rows = DEFAULT_ROWS,
) {
  return manager.attach(toTerminalPeer(ws), "client-1", cols, rows)!;
}

describe("TerminalRuntime", () => {
  describe("common lifecycle scenarios", () => {
    test("creates a new PTY and resumes the same PTY on reconnect", async () => {
      const { manager, processes, createWs } = createHarness({ idleTimeoutMs: 40 });
      const ws1 = createWs();
      const client1 = initClient(manager, ws1);

      expect(processes).toHaveLength(1);
      expect(ws1.controlMessages[0]).toEqual({ type: "ready", resumed: false });

      processes[0].emitOutput("hello");
      client1.detach();
      processes[0].emitOutput(" world");

      const ws2 = createWs();
      initClient(manager, ws2, 100, 30);

      expect(processes).toHaveLength(1);
      expect(ws2.controlMessages[0]).toEqual({ type: "ready", resumed: true });
      expect(processes[0].resizes).toContainEqual({ cols: 100, rows: 30 });
      expect(ws2.outputText()).toBe(replayOf("hello world", 100, 30));

      // Ensure reconnect cancels idle teardown.
      await Bun.sleep(70);
      expect(processes[0].killed).toBe(false);
    }, 1000);

    test("replaces an existing socket and ignores the displaced one", () => {
      const { manager, processes, createWs } = createHarness();
      const ws1 = createWs();
      const client1 = initClient(manager, ws1);

      expect(processes).toHaveLength(1);

      const ws2 = createWs();
      initClient(manager, ws2);

      expect(processes).toHaveLength(1);
      expect(ws1.closeEvents).toContainEqual({ code: 4000, reason: "replaced" });
      expect(ws2.controlMessages[0]).toEqual({ type: "ready", resumed: true });

      client1.input(textEncoder.encode("stale"));
      client1.resize(120, 40);
      client1.drain();
      client1.detach();
      client1.close();

      expect(processes[0].writes).toEqual([]);
      expect(processes[0].resizes).not.toContainEqual({ cols: 120, rows: 40 });
      expect(processes[0].killed).toBe(false);
      expect(ws2.controlMessages).toEqual([{ type: "ready", resumed: true }]);
      processes[0].emitOutput("still-owned");
      expect(ws2.outputText()).toContain("still-owned");
    });

    test("destroys a disconnected PTY after its idle timeout", async () => {
      const { manager, processes, createWs } = createHarness({ idleTimeoutMs: 30 });
      const ws1 = createWs();
      const client1 = initClient(manager, ws1);

      client1.detach();
      await Bun.sleep(70);

      expect(processes[0].killed).toBe(true);

      const ws2 = createWs();
      initClient(manager, ws2);

      expect(processes).toHaveLength(2);
      expect(ws2.controlMessages[0]).toEqual({ type: "ready", resumed: false });
    }, 1000);

    test("output from a detached PTY restarts its idle timeout", async () => {
      const { manager, processes, createWs } = createHarness({ idleTimeoutMs: 100 });
      const client1 = initClient(manager, createWs());

      client1.detach();
      await Bun.sleep(50);
      processes[0].emitOutput("still building");
      await Bun.sleep(70);
      expect(processes[0].killed).toBe(false);

      await Bun.sleep(80);
      expect(processes[0].killed).toBe(true);
    }, 1000);

    test("a new PTY at the cap closes the detached PTY idle longest", () => {
      const { manager, processes, createWs } = createHarness();
      const clients = Array.from({ length: 10 }, (_, id) =>
        manager.attach(toTerminalPeer(createWs()), `client-${id}`)!,
      );
      clients[1].detach();
      clients[2].detach();
      processes[1].emitOutput("still building");

      const ws = createWs();
      manager.attach(toTerminalPeer(ws), "client-10");

      expect(processes).toHaveLength(11);
      expect(processes.flatMap(({ killed }, index) => (killed ? [index] : []))).toEqual([2]);
      expect(ws.controlMessages).toEqual([{ type: "ready", resumed: false }]);
    });

    test("refuses a new PTY while every PTY at the cap is attached", () => {
      const { manager, processes, createWs } = createHarness();
      for (let id = 0; id < 10; id++) manager.attach(toTerminalPeer(createWs()), `client-${id}`);

      const ws = createWs();
      expect(manager.attach(toTerminalPeer(ws), "client-10")).toBeUndefined();

      expect(processes).toHaveLength(10);
      expect(ws.closeEvents).toEqual([{ code: undefined, reason: "max-sessions" }]);
    });

    test("destroys PTY immediately on explicit close", () => {
      const { manager, processes, createWs } = createHarness();
      const ws1 = createWs();
      const client1 = initClient(manager, ws1);

      client1.close();

      expect(processes[0].terminalClosed).toBe(true);
      expect(processes[0].killed).toBe(true);

      const ws2 = createWs();
      initClient(manager, ws2);

      expect(processes).toHaveLength(2);
      expect(ws2.controlMessages[0]).toEqual({ type: "ready", resumed: false });
    });

    test("shuts down once every shell has exited", async () => {
      const { manager, processes, createWs } = createHarness();
      manager.attach(toTerminalPeer(createWs()), "client-1");
      manager.attach(toTerminalPeer(createWs()), "client-2");
      processes[1].lingers = true;

      let disposed = false;
      void manager.dispose().then(() => {
        disposed = true;
      });
      await Bun.sleep(0);
      expect(disposed).toBe(false);

      processes[1].resolveExit();
      await Bun.sleep(0);
      expect(disposed).toBe(true);
    });

    test("forwards binary input chunks directly to PTY writes", () => {
      const { manager, processes, createWs } = createHarness();
      const ws1 = createWs();
      const client1 = initClient(manager, ws1);

      const input = textEncoder.encode("ls\n");
      client1.input(input);

      expect(processes[0].writes).toHaveLength(1);
      expect(processes[0].writes[0]).toBe(input);
    });
  });

  describe("output scenarios", () => {
    test("a socket that fell behind holds live output until it drains, then resyncs", () => {
      const { manager, processes, createWs } = createHarness();
      const ws = createWs();
      const client = initClient(manager, ws);
      const send = spyOn(ws, "send");

      ws.bufferedAmount = 1024 * 1024;
      processes[0].emitOutput("one\r\n");
      ws.bufferedAmount = 0;
      processes[0].emitOutput("two\r\n");
      expect(send).not.toHaveBeenCalled();

      client.drain();
      processes[0].emitOutput("three\r\n");

      const [ready, replay, live] = sentMessages(send);
      expect(ready).toEqual({ type: "ready", resumed: true });
      expect(replay).toBe(replayOf("one\r\ntwo\r\n"));
      expect(live).toBe("three\r\n");
    });

    test("answers each resize after the output before it, even at the same size", () => {
      const { manager, processes, createWs } = createHarness();
      const ws = createWs();
      const client = initClient(manager, ws);
      const send = spyOn(ws, "send");

      processes[0].emitOutput("old");
      client.resize(100, 30);
      client.resize(100, 30);
      processes[0].emitOutput("new");

      expect(processes[0].resizes.at(-1)).toEqual({ cols: 100, rows: 30 });
      expect(sentMessages(send)).toEqual([
        "old",
        { type: "resize", cols: 100, rows: 30 },
        { type: "resize", cols: 100, rows: 30 },
        "new",
      ]);
    });

    test("a socket that fell behind gets its answer before a replay at that size", () => {
      const { manager, processes, createWs } = createHarness();
      const ws = createWs();
      const client = initClient(manager, ws);
      const send = spyOn(ws, "send");

      ws.bufferedAmount = 1024 * 1024;
      processes[0].emitOutput("one\r\n");
      client.resize(100, 30);
      ws.bufferedAmount = 0;
      client.drain();

      expect(sentMessages(send)).toEqual([
        { type: "resize", cols: 100, rows: 30 },
        { type: "ready", resumed: true },
        replayOf("one\r\n", 100, 30),
      ]);
    });

    test("answers a shell's query only when no socket receives it", () => {
      const { manager, processes, createWs } = createHarness();
      const client1 = initClient(manager, createWs());
      const cursorPositionRequest = "\x1b[6n";

      processes[0].emitOutput(cursorPositionRequest);
      client1.detach();
      processes[0].emitOutput(cursorPositionRequest);
      const ws2 = createWs();
      initClient(manager, ws2);
      ws2.bufferedAmount = 1024 * 1024;
      processes[0].emitOutput(cursorPositionRequest);

      const replies = processes[0].writes.map((reply) => textDecoder.decode(reply as Uint8Array));
      expect(replies).toEqual(["\x1b[1;1R", "\x1b[1;1R"]);
    });
  });

  describe("edge-case session ownership", () => {
    test("a socket behind at exit sees the last screen, then exit and a close", async () => {
      const { manager, processes, createWs } = createHarness();
      const ws = createWs();
      initClient(manager, ws);
      const send = spyOn(ws, "send");

      ws.bufferedAmount = 1024 * 1024;
      processes[0].emitOutput("last output");
      processes[0].resolveExit();
      await processes[0].exited;

      const [ready, replay, exit] = sentMessages(send);
      expect(ready).toEqual({ type: "ready", resumed: true });
      expect(replay).toBe(replayOf("last output"));
      expect(exit).toEqual({ type: "exit" });
      expect(ws.closeEvents).toEqual([{ code: 1000, reason: "exit" }]);
    });

    test("ignores stale process exits after a replacement session is created", async () => {
      const { manager, processes, createWs } = createHarness();
      const ws1 = createWs();
      const client1 = initClient(manager, ws1);

      client1.close();
      expect(processes).toHaveLength(1);

      const ws2 = createWs();
      initClient(manager, ws2);
      expect(processes).toHaveLength(2);

      processes[0].resolveExit();
      await processes[0].exited;

      expect(ws2.controlMessages).not.toContainEqual({ type: "exit" });

      processes[1].emitOutput("still-alive\n");
      expect(ws2.outputText()).toContain("still-alive\n");
    }, 1000);
  });
});
