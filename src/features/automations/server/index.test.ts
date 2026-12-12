import { describe, expect, onTestFinished, setSystemTime, spyOn, test } from "bun:test";
import { openTestDatabase } from "@/server/testFixtures";
import * as sessions from "@sessions/server/runtime";
import { subscribeWorkspaceEvents } from "@workspace/server/events";
import type { SessionCompletion } from "@sessions/model";
import type { WorkspaceEvent } from "@workspace/model/events";
import type { Automation, AutomationOptions } from "../model";
import { AutomationDatabase } from "./database";
import {
  createAutomation,
  deleteAutomation,
  listAutomations,
  runAutomation,
  updateAutomation,
} from "./index";
import { runSchedulerTick } from "./scheduler";

const options = {
  title: "Daily summary",
  prompt: "Summarize the repository.",
  model: { provider: "copilot", name: "gpt-5", reasoningEffort: "high" },
  cron: "0 9 * * *",
  cwd: "/repo/automation",
} satisfies AutomationOptions;

describe("automation lifecycle", () => {
  test("publishes definition changes and deletes the session before its definition", async () => {
    const { database, events, deleteSession } = await setup();
    const created = await createAutomation(options);
    const updated = await updateAutomation(created.id, { ...options, title: "Morning summary" });
    expect(await listAutomations()).toEqual([updated]);
    expect(updated.title).toBe("Morning summary");

    deleteSession.mockImplementationOnce(async (sessionId) => {
      expect(sessionId).toBe(created.id);
      expect(await database.get(sessionId)).toEqual(updated);
    });
    expect(await deleteAutomation(created.id)).toBe(true);
    expect(deleteSession).toHaveBeenCalledTimes(1);
    expect(await listAutomations()).toEqual([]);
    expect(events).toEqual([
      { type: "automation.upserted", automation: created },
      { type: "automation.upserted", automation: updated },
      { type: "automation.deleted", automationId: created.id },
    ]);
  });

  test("does not publish or tear down a definition that does not exist", async () => {
    const { events, deleteSession } = await setup();
    await expect(updateAutomation("missing", options)).rejects.toThrow("Automation not found");
    expect(await deleteAutomation("missing")).toBe(false);
    expect(deleteSession).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  test("runs the saved definition under its stable ID", async () => {
    const { database, recreate } = await setup();
    const automation = await database.create(options);

    expect(await runAutomation(automation.id)).toEqual({
      sessionId: automation.id,
      started: true,
    });
    expect(recreate).toHaveBeenCalledWith(
      automation.id,
      { content: options.prompt, model: options.model },
      { directory: options.cwd, name: options.title },
    );
  });

  test("does not replace an active run", async () => {
    const { database, running, recreate } = await setup();
    const automation = await database.create(options);
    running.mockReturnValue(true);

    expect(await runAutomation(automation.id)).toEqual({
      sessionId: automation.id,
      started: false,
    });
    expect(recreate).not.toHaveBeenCalled();
  });

  test("coalesces concurrent starts before a live session exists", async () => {
    const { database, recreate } = await setup();
    const automation = await database.create(options);

    const results = await Promise.all([runAutomation(automation.id), runAutomation(automation.id)]);

    expect(results).toEqual([
      { sessionId: automation.id, started: true },
      { sessionId: automation.id, started: false },
    ]);
    expect(recreate).toHaveBeenCalledTimes(1);
  });

  test("releases a finished run's connection and permits another under the same session ID", async () => {
    const { database, completion, released, recreate } = await setup();
    const automation = await database.create(options);
    await runAutomation(automation.id);

    completion.resolve({ status: "completed" });
    expect(await released.promise).toBe(automation.id);

    recreate.mockResolvedValueOnce({
      disposition: "started",
      waitForCompletion: () => new Promise(() => {}),
    });
    expect(await runAutomation(automation.id)).toEqual({
      sessionId: automation.id,
      started: true,
    });
    expect(recreate.mock.calls.map(([sessionId]) => sessionId)).toEqual([
      automation.id,
      automation.id,
    ]);
  });

  test("a failed start leaves metadata unchanged and permits another run", async () => {
    const { database, events, recreate } = await setup();
    const automation = await database.create(options);
    recreate.mockRejectedValueOnce(new Error("Could not recreate session"));

    await expect(runAutomation(automation.id)).rejects.toThrow("Could not recreate session");
    expect(await database.get(automation.id)).toEqual(automation);
    expect(events).toEqual([]);
    expect(await runAutomation(automation.id)).toEqual({ sessionId: automation.id, started: true });
  });

  test("publishes every claim before the first start, so newer edits and deletes win", async () => {
    const { database, events, recreate, completion } = await setup();
    const log = spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => {
      log.mockRestore();
      setSystemTime();
    });
    const every = { ...options, cron: "* * * * *" };
    setSystemTime(new Date("2026-02-14T10:00:00.000Z"));
    const failing = await database.create({ ...every, title: "Fails" });
    setSystemTime(new Date("2026-02-14T10:01:00.000Z"));
    const edited = await database.create({ ...every, title: "Edited" });
    setSystemTime(new Date("2026-02-14T10:02:00.000Z"));
    const deleted = await database.create({ ...every, title: "Deleted" });
    setSystemTime(new Date("2026-02-14T10:03:30.000Z"));
    let publishedBeforeFirstStart: WorkspaceEvent[] = [];
    let renamed: Automation | undefined;
    recreate.mockImplementation(async (sessionId) => {
      if (sessionId !== failing.id) {
        return { disposition: "started", waitForCompletion: () => completion.promise };
      }
      publishedBeforeFirstStart = [...events];
      renamed = await updateAutomation(edited.id, { ...every, title: "Renamed", prompt: "New" });
      await deleteAutomation(deleted.id);
      throw new Error("Could not start");
    });

    await runSchedulerTick();
    const claims = [failing, edited, deleted].map((automation) => ({
      type: "automation.upserted" as const,
      automation: { ...automation, nextRunAt: "2026-02-14T10:04:00.000Z" },
    }));
    expect(publishedBeforeFirstStart).toEqual(claims);
    expect(events).toEqual([
      ...claims,
      { type: "automation.upserted", automation: renamed! },
      { type: "automation.deleted", automationId: deleted.id },
    ]);
    expect(recreate.mock.calls.map(([sessionId, { content }]) => [sessionId, content])).toEqual([
      [failing.id, options.prompt],
      [edited.id, "New"],
    ]);
    const published = [...events];

    await runSchedulerTick();
    expect(recreate).toHaveBeenCalledTimes(2);
    expect(events).toEqual(published);
  });
});

async function setup() {
  const db = await openTestDatabase();
  const database = new AutomationDatabase(db);
  const deleteSession = spyOn(sessions, "deleteSession").mockResolvedValue();
  const running = spyOn(sessions, "isSessionRunning").mockReturnValue(false);
  const completion = Promise.withResolvers<SessionCompletion>();
  const released = Promise.withResolvers<string>();
  const recreate = spyOn(sessions, "recreateSession").mockResolvedValue({
    disposition: "started",
    waitForCompletion: () => completion.promise,
  });
  const release = spyOn(sessions, "releaseIdleConnection").mockImplementation(async (sessionId) => {
    released.resolve(sessionId);
  });
  const events: WorkspaceEvent[] = [];
  const unsubscribe = subscribeWorkspaceEvents((event) => {
    if (event.type.startsWith("automation.")) events.push(event);
  });

  onTestFinished(async () => {
    unsubscribe();
    deleteSession.mockRestore();
    running.mockRestore();
    recreate.mockRestore();
    release.mockRestore();
  });
  return { database, events, deleteSession, running, recreate, completion, released };
}
