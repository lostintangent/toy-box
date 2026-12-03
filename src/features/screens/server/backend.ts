import { chmod, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { RefusalError } from "@/shared/server/http";
import { stopProcess } from "@/shared/server/stopProcess";
import type { FrameSize, ScreenFrame, ScreenInput, ScreenList, ScreenStatus } from "../model";
import { ScreenPacketReader } from "../model/protocol";
import {
  buildScreenBackend,
  SCREEN_BACKEND_EXECUTABLE,
  SCREEN_BACKEND_DIRECTORY,
  SCREEN_BACKEND_REQUIREMENT,
  SCREEN_BACKEND_SUPPORTED,
} from "../backends/build";

/** Captures run at 30 fps as JPEG, sized to their viewers. */
export const SCREEN_CAPTURE = { fps: 30, quality: 0.7 } as const;

/** Thumbnails are JPEG images, no larger than 960 pixels on either side. */
const SCREEN_THUMBNAIL = { size: 960, quality: 0.7 } as const;

/** What the backend reports about one open capture, tagged with its screen. */
export type CaptureEvent =
  | { type: "state"; screenId: string; status: ScreenStatus; reason?: string }
  | ({ type: "frame"; screenId: string } & ScreenFrame);

type Reply =
  | { type: "reply"; requestId: number; ok: true; value: unknown }
  | { type: "reply"; requestId: number; ok: false; error: string };

/** The platform's native backend, which owns capture and host input. */
export type ScreenBackend = {
  list(): Promise<ScreenList>;
  /** A thumbnail of a screen as it is now, as JPEG bytes. */
  thumbnail(screenId: string): Promise<Uint8Array<ArrayBuffer>>;
  /** Starts capturing a screen to fit `size`, and resolves its title. */
  start(screenId: string, size: FrameSize): Promise<string>;
  /** Fits a capture to a new size, once macOS applies it. */
  resize(screenId: string, size: FrameSize): Promise<void>;
  /** Stops a screen's capture, if it has one. */
  stop(screenId: string): Promise<void>;
  /** Releases held input, then raises a window's app. A display has nothing to raise. */
  focus(screenId: string): Promise<void>;
  input(screenId: string, actions: ScreenInput[]): Promise<void>;
  /** Lets go of every key and button held down on the host. */
  releaseInput(): Promise<void>;
  /** Lets it answer what it was sent, then release held input and exit. */
  close(): Promise<void>;
};

/** Each event comes with the packet that carried it, so frames can be forwarded as is. */
export type StartScreenBackend = (
  onEvent: (event: CaptureEvent, packet: Uint8Array) => void,
  onFailure: (error: Error) => void,
  /** An isolated instrumented executable and environment for native benchmarks. */
  options?: { executable: string; env: Record<string, string | undefined> },
) => Promise<ScreenBackend>;

const REQUEST_TIMEOUT_MS = 60_000;

/**
 * Starts the backend: requests go to its stdin as JSON lines, and replies and capture
 * events come back on stdout as packets. Its open pipes keep the server alive, so the
 * server closes it on shutdown; it can't outlive the server either way. A crash, timeout
 * or unreadable packet fails every pending request, and `onFailure` hears about it once.
 */
export const startScreenBackend: StartScreenBackend = async (onEvent, onFailure, options) => {
  const child = Bun.spawn([options?.executable ?? (await backendExecutable())], {
    env: options?.env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  const pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  let lastRequestId = 0;
  /** Why the backend takes no more requests, once it has failed or closed. */
  let failure: Error | undefined;

  /** Rejects the requests still waiting for a reply. */
  function rejectPending(error: Error) {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    pending.clear();
  }

  function fail(error: Error) {
    if (failure) return;
    failure = error;
    rejectPending(error);
    child.kill();
    onFailure(error);
  }

  function settle(reply: Reply, payload: Uint8Array) {
    const request = pending.get(reply.requestId);
    if (!request) return;
    pending.delete(reply.requestId);
    clearTimeout(request.timer);
    if (reply.ok) request.resolve(payload.length ? payload : reply.value);
    else request.reject(new RefusalError(reply.error));
  }

  /**
   * Sends a request and resolves its reply. Requests are written in the order they're made,
   * which is the order the backend runs its commands in.
   */
  async function request<Result = void>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<Result> {
    if (failure) throw failure;
    const id = ++lastRequestId;
    const reply = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(
        () => fail(new Error(`Screen backend timed out handling ${method}.`)),
        REQUEST_TIMEOUT_MS,
      );
      pending.set(id, { resolve, reject, timer });
    });
    try {
      await child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      await child.stdin.flush();
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }
    return (await reply) as Result;
  }

  void child.exited.then((code) => fail(new Error(`Screen backend exited (${code}).`)));
  void (async () => {
    const reader = new ScreenPacketReader();
    for await (const chunk of child.stdout) {
      for (const { metadata, payload, bytes } of reader.push(chunk)) {
        const message = metadata as CaptureEvent | Reply;
        if (message.type === "reply") settle(message, payload);
        else onEvent(message, bytes);
      }
    }
    reader.end();
  })().catch((error: Error) => fail(error));

  return {
    list: () => request<ScreenList>("list"),
    thumbnail: (screenId) =>
      request<Uint8Array<ArrayBuffer>>("thumbnail", { screenId, ...SCREEN_THUMBNAIL }),
    start: (screenId, size) =>
      request<string>("start", { screenId, capture: { ...SCREEN_CAPTURE, ...size } }),
    resize: (screenId, size) => request("resize", { screenId, ...size }),
    stop: (screenId) => request("stop", { screenId }),
    focus: (screenId) => request("focus", { screenId }),
    input: (screenId, actions) => request("input", { screenId, actions }),
    releaseInput: () => request("releaseInput"),
    async close() {
      if (failure) return;
      failure = new Error("Screen backend closed.");
      await stopProcess(child, () => child.stdin.end());
      rejectPending(failure); // Only if it was killed before answering.
    },
  };
};

/** Development builds the backend whenever its source changes; the binary extracts its own copy once per version. */
async function backendExecutable(): Promise<string> {
  if (!SCREEN_BACKEND_SUPPORTED) throw new RefusalError(SCREEN_BACKEND_REQUIREMENT);
  if (!Bun.isStandaloneExecutable) return buildScreenBackend();
  const bytes = await Bun.file(
    join(import.meta.dir, SCREEN_BACKEND_DIRECTORY, SCREEN_BACKEND_EXECUTABLE),
  ).bytes();
  const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const executable = join(
    homedir(),
    ".toy-box",
    "native",
    "screen",
    `${SCREEN_BACKEND_EXECUTABLE}-${hash}`,
  );
  if (!(await Bun.file(executable).exists())) {
    await mkdir(dirname(executable), { recursive: true });
    await Bun.write(executable, bytes);
    await chmod(executable, 0o755);
  }
  return executable;
}
