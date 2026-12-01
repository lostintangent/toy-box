import { fileWatcher } from "@files/server/watcher";
import { refreshSessionArtifacts } from "./runtime";
import { readGroupedSessionIds } from "./state/sessions";
import { retainSessionSnapshots } from "./state/snapshots";

/** Keep artifacts current, and keep pinned sessions' snapshots warm as durable interest. */
export default async function startSessions(): Promise<VoidFunction> {
  const stopObserving = fileWatcher.observeArtifacts(refreshSessionArtifacts);
  void retainSessionSnapshots(await readGroupedSessionIds("pinned"));
  return stopObserving;
}
