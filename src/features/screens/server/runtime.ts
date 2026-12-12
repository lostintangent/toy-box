import { getProcessValue } from "@/shared/server/processState";
import { MAX_FRAME_SIZE } from "../model";
import type { FrameSize, ScreenInput, ScreenList, ScreenStatus } from "../model";
import type { ScreenServerMessage } from "../model/protocol";
import {
  startScreenBackend,
  type CaptureEvent,
  type ScreenBackend,
  type StartScreenBackend,
} from "./backend";

/** Frames a viewer can have unacknowledged. A slower viewer skips ahead to the newest. */
const MAX_FRAMES_IN_FLIGHT = 3;

/** A viewer's socket. */
export type ScreenPeer = {
  send(data: string | Uint8Array): void;
  close(): void;
};

/** What a viewer can do with the screen it views, until it detaches. */
export type ScreenViewer = {
  /** The viewer drew a frame, so it can receive newer ones. */
  acknowledge(sequence: number): void;
  /** The viewer's size changed, so its capture fits its viewers again. */
  resize(size: FrameSize): void;
  /** Gives the viewer control of the host, releasing anything the previous controller held. */
  takeControl(): Promise<void>;
  releaseControl(): Promise<void>;
  input(actions: ScreenInput[]): Promise<void>;
  /** The last viewer to leave closes the capture. */
  detach(): void;
};

type Viewer = {
  capture: Capture;
  peer: ScreenPeer;
  size?: FrameSize;
  inFlight: number[];
  lastSent: number;
};

/** A frame's packet as the backend wrote it, forwarded to viewers unchanged. */
type Frame = { sequence: number; packet: Uint8Array };

/** One native capture, shared by everyone viewing its screen. */
type Capture = {
  screenId: string;
  /** Known once the capture opens, which shows it to its viewers. */
  title?: string;
  status: ScreenStatus;
  /** Why the screen is paused or ended. */
  reason?: string;
  /** Its attached viewers. Ending the capture detaches them all. */
  viewers: Set<Viewer>;
  /** The newest full frame, which every later region applies to. */
  full?: Frame;
  /** The newest frame, full or region. */
  latest?: Frame;
};

/**
 * The server's live screens. A screen is captured while anyone views it, each viewer
 * receives frames at its own pace, and one viewer at a time controls the host.
 */
export class ScreenRuntime {
  #captures = new Map<string, Capture>();
  /**
   * The viewer that controls the host, always an attached one. Each takeover makes a new object,
   * so input sent before a handoff can't count after it.
   */
  #controller?: { viewer: Viewer };
  #started?: Promise<ScreenBackend>;

  constructor(private startBackend: StartScreenBackend = startScreenBackend) {}

  async list(): Promise<ScreenList> {
    return (await this.#backend()).list();
  }

  /** A thumbnail of a screen as it is now, whether or not anyone views it. */
  async thumbnail(screenId: string): Promise<Uint8Array<ArrayBuffer>> {
    return (await this.#backend()).thumbnail(screenId);
  }

  /** Sends a screen to a viewer until it detaches. Its first viewer opens the capture. */
  attach(screenId: string, peer: ScreenPeer, size?: FrameSize): ScreenViewer {
    const existing = this.#captures.get(screenId);
    const capture = existing ?? this.#open(screenId);
    const viewer: Viewer = { capture, peer, size, inFlight: [], lastSent: 0 };
    capture.viewers.add(viewer);
    if (existing && size) this.#fit(capture);
    if (capture.title !== undefined) {
      this.#sendState(viewer);
      this.#sendFrames(viewer);
    }
    return {
      acknowledge: (sequence) => {
        const drawn = viewer.inFlight.indexOf(sequence);
        if (drawn < 0 || !capture.viewers.has(viewer)) return;
        viewer.inFlight.splice(0, drawn + 1);
        this.#sendFrames(viewer);
      },
      resize: (size) => {
        if (!capture.viewers.has(viewer)) return;
        viewer.size = size;
        this.#fit(capture);
      },
      takeControl: () => this.#takeControl(viewer),
      releaseControl: async () => {
        if (this.#controller?.viewer !== viewer) return;
        const released = this.#releaseControl();
        this.#sendState(viewer);
        await released;
      },
      input: async (actions) => {
        const controller = this.#controller;
        const backend = await this.#backend();
        // Control can change hands while this waits; input only counts for its sender.
        if (this.#controller !== controller || controller?.viewer !== viewer)
          throw new Error("Take control before sending screen input.");
        await backend.input(capture.screenId, actions);
      },
      detach: () => {
        if (!capture.viewers.delete(viewer)) return;
        if (this.#controller?.viewer === viewer) this.#releaseControl()?.catch(logError);
        if (!capture.viewers.size) this.#end(capture, "Screen capture released.");
        else this.#fit(capture);
      },
    };
  }

  /**
   * Lets go of the backend as the server shuts down or restarts, so the process can exit.
   * Viewers close without their screens ending, so they reconnect, and the next one starts
   * a new backend.
   */
  async dispose(): Promise<void> {
    const started = this.#started;
    this.#started = undefined;
    this.#controller = undefined;
    for (const { viewers } of this.#captures.values()) {
      for (const { peer } of viewers) peer.close();
      viewers.clear();
    }
    this.#captures.clear();
    await started?.then(
      (backend) => backend.close(),
      () => {},
    );
  }

  #open(screenId: string): Capture {
    const capture: Capture = { screenId, status: "live", viewers: new Set() };
    this.#captures.set(screenId, capture);
    this.#backend()
      .then((backend) => backend.start(screenId, captureSize(capture)))
      .then((title) => {
        capture.title = title;
        for (const viewer of capture.viewers) {
          this.#sendState(viewer);
          this.#sendFrames(viewer);
        }
      })
      .catch((error: Error) => this.#end(capture, error.message));
    return capture;
  }

  /** Gives a viewer control, telling only the viewers whose control changed. */
  async #takeControl(viewer: Viewer): Promise<void> {
    const { capture } = viewer;
    if (!capture.viewers.has(viewer))
      throw new Error("Screen is unavailable. Its display or window may have closed.");
    const previous = this.#controller?.viewer;
    const controller = { viewer };
    this.#controller = controller;
    if (previous !== viewer) {
      if (previous) this.#sendState(previous);
      this.#sendState(viewer);
    }
    try {
      const backend = await this.#backend();
      if (this.#controller !== controller) return;
      await backend.focus(capture.screenId);
    } catch (error) {
      if (this.#controller === controller) {
        this.#controller = undefined;
        this.#sendState(viewer);
      }
      throw error;
    }
  }

  /** Ends control, letting go of anything the controller held down. */
  #releaseControl(): Promise<void> | undefined {
    this.#controller = undefined;
    return this.#started?.then((backend) => backend.releaseInput());
  }

  /** Fits a capture to its viewers. The backend runs commands in order, so the latest fit wins. */
  #fit(capture: Capture): void {
    this.#backend()
      .then((backend) => {
        if (this.#captures.get(capture.screenId) !== capture) return;
        return backend.resize(capture.screenId, captureSize(capture));
      })
      .catch(logError);
  }

  /** Ends a capture: its viewers learn why and close, and the backend stops it. */
  #end(capture: Capture, reason: string): void {
    const { screenId } = capture;
    if (this.#captures.get(screenId) !== capture) return;
    this.#captures.delete(screenId);
    capture.status = "ended";
    capture.reason = reason;
    if (this.#controller?.viewer.capture === capture) this.#releaseControl()?.catch(logError);
    for (const viewer of capture.viewers) {
      this.#sendState(viewer);
      viewer.peer.close();
    }
    capture.viewers.clear();
    // Queued now, the stop follows this capture's start and precedes any reopening's.
    this.#started?.then((backend) => backend.stop(screenId)).catch(logError);
  }

  #backend(): Promise<ScreenBackend> {
    return (this.#started ??= this.startBackend(
      (event, packet) => this.#receive(event, packet),
      (error) => {
        console.error("Screen backend failed:", error);
        this.#started = undefined;
        for (const capture of this.#captures.values()) this.#end(capture, error.message);
      },
    ).catch((error) => {
      this.#started = undefined;
      throw error;
    }));
  }

  #receive(event: CaptureEvent, packet: Uint8Array): void {
    const capture = this.#captures.get(event.screenId);
    if (!capture) return;
    if (event.type === "frame") {
      capture.latest = { sequence: event.sequence, packet };
      if (!event.region) capture.full = capture.latest;
      for (const viewer of capture.viewers) this.#sendFrames(viewer);
    } else if (event.status === "ended") {
      this.#end(capture, event.reason ?? "Screen ended.");
    } else {
      capture.status = event.status;
      capture.reason = event.reason;
      // A paused screen can't take input, so its controller lets go.
      if (event.status === "paused" && this.#controller?.viewer.capture === capture)
        this.#releaseControl()?.catch(logError);
      for (const viewer of capture.viewers) this.#sendState(viewer);
    }
  }

  /** Sends what a viewer hasn't seen: the full frame its regions need, then the newest frame. */
  #sendFrames(viewer: Viewer): void {
    for (const frame of [viewer.capture.full, viewer.capture.latest]) {
      if (!frame || frame.sequence <= viewer.lastSent) continue;
      if (viewer.inFlight.length >= MAX_FRAMES_IN_FLIGHT) return;
      viewer.inFlight.push(frame.sequence);
      viewer.lastSent = frame.sequence;
      viewer.peer.send(frame.packet);
    }
  }

  #sendState(viewer: Viewer): void {
    const { title, status, reason } = viewer.capture;
    const message: ScreenServerMessage = {
      type: "state",
      title,
      status,
      reason,
      hasControl: this.#controller?.viewer === viewer,
    };
    viewer.peer.send(JSON.stringify(message));
  }
}

/** Frames fit the largest size viewers have given, in each dimension, or the cap while none has. */
function captureSize({ viewers }: Capture): FrameSize {
  const sizes = [...viewers].flatMap((viewer) => viewer.size ?? []);
  const largest = (side: keyof FrameSize) =>
    Math.min(MAX_FRAME_SIZE[side], Math.max(...sizes.map((size) => size[side])));
  return sizes.length ? { width: largest("width"), height: largest("height") } : MAX_FRAME_SIZE;
}

function logError(error: unknown) {
  console.error("Screens:", error);
}

export const screenRuntime = getProcessValue("screen-runtime", () => new ScreenRuntime());
