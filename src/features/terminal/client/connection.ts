/**
 * The terminal's WebSocket and wire protocol. Names the tab and requested size in each socket's
 * URL, holds input until ready, and sends a resize only when it differs from what was sent.
 */

import { getOrCreateClientId } from "@workspace/model/config/clientId";
import {
  CLOSE_CODE_REPLACED,
  type TerminalClientMessage,
  type TerminalServerMessage,
} from "../model/protocol";
import { connectSocket } from "@/shared/socket";

const MAX_PENDING_INPUT_CHARS = 32 * 1024;
const TEXT_ENCODER = new TextEncoder();

type TerminalSize = { cols: number; rows: number };

type TerminalConnectionCallbacks = {
  onData: (data: Uint8Array) => void;
  /** Clears the screen before new output, taking `size` when a new socket chose the grid. */
  onReset: (size?: TerminalSize) => void;
  onResize: (cols: number, rows: number) => void;
  onExit: () => void;
  onClose: () => void;
};

export class TerminalConnection {
  readonly #callbacks: TerminalConnectionCallbacks;
  #socket: ReturnType<typeof connectSocket> | undefined;
  #pendingInput = "";
  #requestedSize: TerminalSize | undefined;
  #sentSize: TerminalSize | undefined;
  #hasSeenReady = false;
  #phase: "connecting" | "resuming" | "live" | "resyncing" = "connecting";

  constructor(callbacks: TerminalConnectionCallbacks) {
    this.#callbacks = callbacks;
  }

  /** Connects, and keeps reconnecting until closed. */
  open() {
    this.#socket ??= connectSocket("terminal", {
      params: () => {
        this.#sentSize = this.#requestedSize;
        // Each tab keeps one terminal session, named by the tab's client ID.
        return { id: getOrCreateClientId(), ...this.#sentSize };
      },
      onMessage: (data) => {
        if (typeof data !== "string") {
          const bytes = new Uint8Array(data);
          const phase = this.#phase;
          if (phase !== "resuming" && phase !== "resyncing") return this.#callbacks.onData(bytes);
          this.#callbacks.onReset(phase === "resuming" ? this.#sentSize : undefined);
          this.#callbacks.onData(bytes);
          return this.#activate();
        }
        this.#handleControl(JSON.parse(data) as TerminalServerMessage);
      },
      onClose: (event) => {
        this.#phase = "connecting";
        this.#callbacks.onClose();
        // Another tab took this shell. Typing here takes it back.
        return event.code !== CLOSE_CODE_REPLACED;
      },
    });
  }

  /** Sends input, or holds it until the shell is ready and reconnects right away if down. */
  send(data: string) {
    if (this.#phase === "live" && this.#socket?.send(TEXT_ENCODER.encode(data))) return;
    this.#pendingInput = (this.#pendingInput + data).slice(-MAX_PENDING_INPUT_CHARS);
    this.#socket?.reconnect();
  }

  /** Remembers the container's size and sends it when a live socket hasn't sent it yet. */
  resize(cols: number, rows: number) {
    this.#requestedSize = { cols, rows };
    this.#syncSize();
  }

  /** Stops connecting and drops held input. The server keeps the shell for a while. */
  close() {
    this.#socket?.close();
    this.#socket = undefined;
    this.#pendingInput = "";
    this.#hasSeenReady = false;
    this.#phase = "connecting";
  }

  /** Ends the shell, then closes. */
  end() {
    this.#sendControl({ type: "exit" });
    this.close();
  }

  #handleControl(msg: TerminalServerMessage) {
    if (msg.type === "resize") return this.#callbacks.onResize(msg.cols, msg.rows);
    if (msg.type === "exit") {
      this.close();
      return this.#callbacks.onExit();
    }
    const replaced = this.#hasSeenReady && !msg.resumed;
    this.#hasSeenReady = true;
    if (msg.resumed) {
      this.#phase = this.#phase === "live" ? "resyncing" : "resuming";
      return;
    }
    // Input held for a previous shell must not run in a replacement shell.
    if (replaced) this.#pendingInput = "";
    this.#callbacks.onReset(this.#sentSize);
    this.#activate();
  }

  #activate() {
    this.#phase = "live";
    if (this.#pendingInput && this.#socket?.send(TEXT_ENCODER.encode(this.#pendingInput)))
      this.#pendingInput = "";
    this.#syncSize();
  }

  #syncSize() {
    const size = this.#requestedSize;
    if (this.#phase !== "live" || !size) return;
    if (size.cols === this.#sentSize?.cols && size.rows === this.#sentSize?.rows) return;
    if (this.#sendControl({ type: "resize", cols: size.cols, rows: size.rows }))
      this.#sentSize = size;
  }

  #sendControl(message: TerminalClientMessage) {
    return this.#socket?.send(JSON.stringify(message));
  }
}
