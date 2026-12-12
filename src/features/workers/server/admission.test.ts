import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  onTestFinished,
  spyOn,
  test,
} from "bun:test";
import * as sessionsRuntime from "@sessions/server/runtime";
import * as filePaths from "@files/server/paths";
import { sessionFile } from "@files/model";
import { AppDatabase } from "@apps/server/database";
import { openTestDatabase } from "@/server/testFixtures";
import type { SessionCompletion } from "@sessions/model";
import { WorkerDatabase } from "./database";

const realSessionsRuntime = { ...sessionsRuntime };
const realFilePaths = { ...filePaths };

/** Each started Session runs until its test settles it. */
let sessions: Map<string, ReturnType<typeof Promise.withResolvers<SessionCompletion>>>;
let workers: WorkerDatabase;
let apps: AppDatabase;

const createSessionMock = mock(
  async (...[sessionId]: Parameters<typeof sessionsRuntime.createSession>) => {
    const completion = Promise.withResolvers<SessionCompletion>();
    sessions.set(sessionId, completion);
    return { disposition: "started" as const, waitForCompletion: () => completion.promise };
  },
);

mock.module("@sessions/server/runtime", () => ({
  ...realSessionsRuntime,
  createSession: createSessionMock,
  deleteSession: async (sessionId: string) => {
    await workers.delete(sessionId);
  },
  abortSession: async (sessionId: string) => {
    sessions.get(sessionId)?.resolve({ status: "completed" });
    return true;
  },
  getSessionDirectory: async () => undefined,
  getSessionSnapshot: async () => undefined,
}));
mock.module("@files/server/paths", () => ({
  ...realFilePaths,
  resolveWorkspaceFile: () => import.meta.path,
}));

const { spawnWorkerFromRequest, cancelWorkerFromRequest } = await import("./admission");
const { getActiveWorker } = await import("./registry");
const { subscribeWorkspaceEvents } = await import("@workspace/server/events");
const log = spyOn(console, "error").mockImplementation(() => {});

afterAll(() => {
  mock.module("@sessions/server/runtime", () => realSessionsRuntime);
  mock.module("@files/server/paths", () => realFilePaths);
  log.mockRestore();
});

beforeEach(async () => {
  sessions = new Map();
  const db = await openTestDatabase();
  workers = new WorkerDatabase(db);
  apps = new AppDatabase(db);
  createSessionMock.mockClear();
});

afterEach(async () => {
  for (const session of sessions.values()) session.resolve({ status: "completed" });
  await sessionsRuntime.waitForSessions([...sessions.keys()]);
});

const file = sessionFile("toy-box-parent", "report.csv");
const createApp = () =>
  apps.create({ definitionId: "regex", title: "Regex", color: "#8b5cf6", state: { flags: "g" } });

describe("worker admission", () => {
  test("admits a file Worker grounded in the file's resolved path", async () => {
    const { sessionId } = await spawnWorkerFromRequest({
      type: "file",
      file,
      name: "Generate row 18",
      metadata: { placeholderId: "row-a" },
      message: { content: "Append one row." },
    });

    expect(await workers.get(sessionId, { type: "file", file })).toEqual({
      type: "file",
      file,
      sessionId,
      createdAt: expect.any(String),
      ephemeral: true,
      name: "Generate row 18",
      metadata: { placeholderId: "row-a" },
    });
    expect(getActiveWorker(sessionId)).toBeDefined();
    const [, { content }] = createSessionMock.mock.calls[0]!;
    expect(content).toStartWith(
      `You are a focused background worker for a file. The file is ${import.meta.path}.`,
    );
    expect(content).toEndWith("\n\nTask from the editor:\nAppend one row.");
  });

  test("scopes app Workers to their app, running them concurrently and retaining only durable ones", async () => {
    const app = await createApp();
    const ephemeral = await spawnWorkerFromRequest({
      type: "app",
      appId: app.id,
      message: { content: "Find a pattern.", model: { provider: "copilot", name: "gpt-5" } },
      location: { directory: "/repo", useWorktree: true },
    });
    const durable = await spawnWorkerFromRequest({
      type: "app",
      appId: app.id,
      ephemeral: false,
      message: { content: "Keep a pattern." },
    });

    expect(createSessionMock).toHaveBeenCalledTimes(2);
    const [, message, options] = createSessionMock.mock.calls[0]!;
    expect(message).toMatchObject({ model: { provider: "copilot", name: "gpt-5" } });
    expect(options).toMatchObject({ directory: "/repo", useWorktree: true });
    const { content } = message;
    expect(content).toStartWith('You are a background worker owned by the Toy Box app "Regex".');
    expect(content).toContain(`The app instance ID is "${app.id}".`);
    expect(content).not.toContain('"flags"');
    expect(content).toEndWith("\n\nTask from the app:\nFind a pattern.");

    for (const { sessionId } of [ephemeral, durable]) {
      sessions.get(sessionId)!.resolve({ status: "completed" });
    }
    await sessionsRuntime.waitForSessions([ephemeral.sessionId, durable.sessionId]);
    expect(await workers.list({ type: "app", appId: app.id })).toEqual([
      expect.objectContaining({ sessionId: durable.sessionId, ephemeral: false }),
    ]);
  });

  test("cancels a Worker only through its own file or app", async () => {
    const app = await createApp();
    const fileWorker = await spawnWorkerFromRequest({
      type: "file",
      file,
      message: { content: "Append one row." },
    });
    const appWorker = await spawnWorkerFromRequest({
      type: "app",
      appId: app.id,
      message: { content: "Find a pattern." },
    });

    const workerSessionId = fileWorker.sessionId;
    for (const owner of [
      { type: "file", file: sessionFile("toy-box-parent", "other.csv") },
      { type: "file", file: sessionFile("toy-box-other", "report.csv") },
      { type: "app", appId: app.id },
    ] as const) {
      await expect(cancelWorkerFromRequest({ ...owner, workerSessionId })).resolves.toBe(false);
    }
    await expect(
      cancelWorkerFromRequest({
        type: "app",
        appId: "other-app",
        workerSessionId: appWorker.sessionId,
      }),
    ).resolves.toBe(false);
    expect(getActiveWorker(workerSessionId)).toBeDefined();

    await expect(cancelWorkerFromRequest({ type: "file", file, workerSessionId })).resolves.toBe(
      true,
    );
    expect(getActiveWorker(workerSessionId)).toBeUndefined();
    expect(getActiveWorker(appWorker.sessionId)).toBeDefined();
  });

  test("rejects a missing app without starting a Session", async () => {
    await expect(
      spawnWorkerFromRequest({ type: "app", appId: "missing", message: { content: "Go." } }),
    ).rejects.toThrow("Workers require an existing app.");
    expect(createSessionMock).not.toHaveBeenCalled();
  });

  test("rejects an app deleted once its Worker is published, without starting a Session", async () => {
    const app = await createApp();
    onTestFinished(
      subscribeWorkspaceEvents((event) => {
        if (event.type === "worker.started") void apps.delete(app.id);
      }),
    );

    await expect(
      spawnWorkerFromRequest({ type: "app", appId: app.id, message: { content: "Go." } }),
    ).rejects.toThrow("The app was deleted before its worker started.");
    expect(createSessionMock).not.toHaveBeenCalled();
    expect(await workers.list("app")).toEqual([]);
  });
});
