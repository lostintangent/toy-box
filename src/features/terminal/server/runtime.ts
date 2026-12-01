import { getProcessValue } from "@/shared/server/processState";
import { stopProcess } from "@/shared/server/stopProcess";
import { Debouncer } from "@tanstack/pacer/debouncer";
import type { Subprocess } from "bun";
import type { Peer } from "crossws";
import { Terminal } from "thrush";
import { CLOSE_CODE_REPLACED, type TerminalServerMessage } from "../model/protocol";

/** How long a PTY lives with no socket and no output, so returning to its tab resumes the shell. */
const IDLE_TIMEOUT_MINUTES = 30;
/** Concurrent PTYs, which protects the single-user server process. */
const MAX_SESSIONS = 10;
/**
 * Output a socket can have buffered before it falls behind and skips live output, so a stalled
 * tab can't grow server memory.
 */
const MAX_BUFFERED_BYTES = 1024 * 1024;

type TerminalPeer = Pick<Peer, "bufferedAmount" | "close" | "send" | "websocket">;

/** One tab's shell and the socket currently showing it. */
interface PTYSession {
  proc: PTYProcess;
  peer?: TerminalPeer;
  idleClose: Debouncer<() => void>;
  scrollback: Terminal;
  /** The socket skipped live output, so it shows the screen afresh once its buffer empties. */
  behind: boolean;
}

/**
 * The server's live terminals. Each tab's `clientId` owns at most one PTY, shown on one
 * socket at a time, and the PTY outlives that socket until it idles out, so returning to the tab
 * resumes it.
 */
export class TerminalRuntime {
  /** Detached sessions stay in the order they went idle, so the first has been idle longest. */
  #sessions = new Map<string, PTYSession>();
  #idleTimeoutMs: number;
  #spawnProcess: SpawnPTYProcess;

  constructor({
    idleTimeoutMs = IDLE_TIMEOUT_MINUTES * 60_000,
    spawnProcess = defaultSpawnProcess,
  }: { idleTimeoutMs?: number; spawnProcess?: SpawnPTYProcess } = {}) {
    this.#idleTimeoutMs = idleTimeoutMs;
    this.#spawnProcess = spawnProcess;
  }

  /** Shows a client's PTY on a socket, returning the operations bound to that socket. */
  attach(peer: TerminalPeer, clientId: string, cols = 80, rows = 24, shell?: string) {
    let session = this.#sessions.get(clientId);
    if (!session) {
      if (this.#sessions.size >= MAX_SESSIONS) {
        // The detached shell idle longest makes room, so only ten attached shells refuse another.
        const idlest = [...this.#sessions].find(([, s]) => !s.peer);
        if (!idlest) {
          peer.close(undefined, "max-sessions");
          return;
        }
        this.#end(idlest[0], idlest[1], false);
      }

      session = this.#start(clientId, peer, cols, rows, shell);
      this.#sessions.set(clientId, session);
      send(session, { type: "ready", resumed: false });
    } else {
      // The replay after ready is at the size the URL names, so this resize gets no answer.
      session.proc.terminal?.resize(cols, rows);
      session.scrollback.resize(cols, rows);
      // Install the new socket before closing the old one, so the old socket's
      // delayed close event cannot start the idle timer.
      const replaced = session.peer;
      session.peer = peer;
      session.idleClose.cancel();
      replaced?.close(CLOSE_CODE_REPLACED, "replaced");
      resync(session);
    }

    const owns = () => session.peer === peer;
    return {
      input: (data: string | Uint8Array) => {
        if (owns()) session.proc.terminal?.write(data);
      },
      // Answers at its place in output, even while behind, so a replay matches the answer before.
      resize: (cols: number, rows: number) => {
        if (!owns()) return;
        session.proc.terminal?.resize(cols, rows);
        session.scrollback.resize(cols, rows);
        send(session, { type: "resize", cols, rows });
      },
      drain: () => {
        if (owns() && session.behind && peer.bufferedAmount === 0) resync(session);
      },
      close: () => {
        if (owns()) this.#end(clientId, session, false);
      },
      detach: () => {
        if (!owns()) return;
        session.peer = undefined;
        this.#restartIdleTimer(clientId, session);
      },
    };
  }

  /**
   * Ends every shell as the server shuts down, resolving once they've exited so the server
   * reaps them. Their sockets close, so clients reconnect.
   */
  async dispose() {
    const entries = [...this.#sessions];
    for (const [clientId, session] of entries) this.#end(clientId, session, false);
    await Promise.all(entries.map(([, { proc }]) => proc.exited));
  }

  #start(
    clientId: string,
    peer: TerminalPeer,
    cols: number,
    rows: number,
    shell = process.env.SHELL || "bash",
  ): PTYSession {
    const scrollback = new Terminal(cols, rows);
    const proc = this.#spawnProcess({
      shell,
      cwd: process.cwd(),
      env: {
        ...process.env,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
      },
      cols,
      rows,
      onData: (data) => {
        if (data.byteLength === 0 || this.#sessions.get(clientId) !== session) return;
        if (!session.peer) this.#restartIdleTimer(clientId, session);
        const reply = scrollback.write(data);
        // A browser that receives the output answers its queries, so the shell hears this reply
        // only when none does.
        if (!sendOutput(session, data) && reply) proc.terminal?.write(reply);
      },
    });

    const session: PTYSession = {
      proc,
      peer,
      idleClose: new Debouncer(() => this.#end(clientId, session, false), {
        wait: this.#idleTimeoutMs,
      }),
      scrollback,
      behind: false,
    };

    proc.exited
      .then(() => this.#end(clientId, session, true))
      .catch((error) => {
        console.error("[terminal] PTY exited with error:", error);
      });

    return session;
  }

  /** Ends a live shell once, after natural exit or on close, eviction, idle or shutdown. */
  #end(clientId: string, session: PTYSession, natural: boolean) {
    if (this.#sessions.get(clientId) !== session) return;
    this.#sessions.delete(clientId);
    session.idleClose.cancel();
    if (natural) {
      // No drain can resync a socket once its shell is gone, so it sees the last screen now.
      if (session.behind) resync(session);
      send(session, { type: "exit" });
      session.peer?.close(1000, "exit");
    } else {
      session.peer?.close();
      void stopProcess(session.proc, () => {
        session.proc.terminal?.close();
        session.proc.kill();
      });
    }
    session.peer = undefined;
    session.scrollback.dispose();
  }

  #restartIdleTimer(clientId: string, session: PTYSession) {
    this.#sessions.delete(clientId);
    this.#sessions.set(clientId, session);
    session.idleClose.maybeExecute();
  }
}

/** Shows the screen afresh on the session's socket, which then follows live output again. */
function resync(session: PTYSession) {
  session.behind = false;
  send(session, { type: "ready", resumed: true });
  send(session, session.scrollback.replay());
}

/** Sends live output unless the socket has fallen behind, and returns whether it sent. */
function sendOutput(session: PTYSession, data: Uint8Array) {
  session.behind ||= (session.peer?.bufferedAmount ?? 0) >= MAX_BUFFERED_BYTES;
  return !session.behind && send(session, data);
}

function send(session: PTYSession, payload: TerminalServerMessage | Uint8Array) {
  const { peer } = session;
  try {
    if (peer?.websocket.readyState !== WebSocket.OPEN) return false;
    peer.send(payload instanceof Uint8Array ? payload : JSON.stringify(payload));
    return true;
  } catch (error) {
    console.error("[terminal] Error sending to socket:", error);
    return false;
  }
}

// Test abstractions that allow injecting a fake PTY process for testing

type PTYProcess = Pick<Subprocess, "kill" | "exited"> & {
  terminal?: {
    write(data: string | Uint8Array): void;
    resize(cols: number, rows: number): void;
    close(): void;
  };
};

interface PTYSpawnRequest {
  shell: string;
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
  onData: (data: Uint8Array) => void;
}

type SpawnPTYProcess = (request: PTYSpawnRequest) => PTYProcess;

function defaultSpawnProcess({ shell, cwd, env, cols, rows, onData }: PTYSpawnRequest): PTYProcess {
  return Bun.spawn([shell], {
    cwd,
    env,
    terminal: {
      cols,
      rows,
      name: "xterm-256color",
      data: (_, data) => onData(data),
    },
  });
}

export const terminalRuntime = getProcessValue("terminal-runtime", () => new TerminalRuntime());
