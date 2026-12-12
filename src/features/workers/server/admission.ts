// Server-only worker admission: validate untrusted owners, then spawn through
// the supervisor.

import type { CancelWorkerInput, SpawnWorkerInput } from "../model";
import { spawnWorker } from "./supervisor";
import { cancelWorker, getActiveWorker } from "./registry";
import { WorkerDatabase } from "./database";
import { getStateDatabase } from "@/server/database";
import { AppDatabase } from "@apps/server/database";
import { resolveWorkspaceFile } from "@files/server/paths";
import { workspaceFileId } from "@files/model";

export async function spawnWorkerFromRequest(
  input: SpawnWorkerInput,
): Promise<{ sessionId: string }> {
  const { message, location, name, metadata } = input;
  if (input.type === "file") {
    const absolutePath = resolveWorkspaceFile(input.file);
    if (!absolutePath || !(await Bun.file(absolutePath).stat()).isFile()) {
      throw new Error("Invalid file path.");
    }
    const { sessionId } = await spawnWorker({
      owner: { type: "file", file: input.file },
      location,
      name,
      metadata,
      retention: "ephemeral",
      message: {
        ...message,
        content: `You are a focused background worker for a file. The file is ${absolutePath}.

Read that exact file immediately before acting and persist the substantive result there. Modify that file in place without creating a copy. Other workers or the user may edit the file concurrently, so reread it immediately before every write, merge your intended change into the latest contents, and never overwrite unrelated intervening changes. Preserve unrelated content, inspect other files only when the task requires context, and do not leave the result only in your final response.

Task from the editor:
${message.content}`,
      },
    });
    return { sessionId };
  }

  const db = await getStateDatabase();
  const apps = new AppDatabase(db);
  const app = await apps.get(input.appId);
  if (!app) throw new Error("Workers require an existing app.");
  const { sessionId } = await spawnWorker({
    owner: { type: "app", appId: app.id },
    location,
    name,
    metadata,
    retention: (input.ephemeral ?? true) ? "ephemeral" : "durable",
    message: {
      ...message,
      content: `You are a background worker owned by the Toy Box app "${app.title}".

The app instance ID is "${app.id}". The get_app and update_app tools are scoped to this owning app, so do not pass an app ID to either one.

Complete the app task below. Before state-dependent work, call get_app for the latest state, schema, and revision. When the task calls for a durable app-state change, persist the complete next state by calling update_app with that revision. If update_app reports a conflict, apply the intended change to the returned current state and retry with its revision. When the task asks only for a result, return it in your final response without reading or writing state merely to carry that response.

Task from the app:
${message.content}`,
    },
    // App deletion cancels only published workers, so recheck the app once this one is published.
    admit: async (worker) => {
      if (await apps.get(app.id)) return new WorkerDatabase(db).create(worker);
      throw new Error("The app was deleted before its worker started.");
    },
  });
  return { sessionId };
}

export async function cancelWorkerFromRequest(input: CancelWorkerInput): Promise<boolean> {
  const worker = getActiveWorker(input.workerSessionId);
  const owned =
    input.type === "file"
      ? worker?.type === "file" && workspaceFileId(worker.file) === workspaceFileId(input.file)
      : worker?.type === "app" && worker.appId === input.appId;
  return owned ? cancelWorker(input.workerSessionId) : false;
}
