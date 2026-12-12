// Session snapshot cache and cold-path loader. Live executions own active state;
// idle sessions resolve from this in-memory snapshot first, then provider history.
// Readers share a cached snapshot without copying, since the reducer replaces every
// branch it changes.
//
// Providers decide whether their durable history still matches a captured
// snapshot; the cache owns retention and lifetime, not native persistence timing.
// Each rebuild takes a fresh revision, so a client holding an older one is
// brought current with a snapshot rather than a replay.
//
// Retained sessions keep their slot through rotation, so a session the
// workspace has declared interest in survives ordinary churn.

import { isHistoryCurrent, readSessionHistory } from "../providers";
import { listSessionArtifacts } from "../artifacts";
import { replaySessionHistory } from "@sessions/model/reducer";
import { nextRevision } from "../runtime/eventLog";
import { sharedMap, sharedSet } from "@/shared/server/processState";
import type { SessionState } from "@sessions/model";

const SNAPSHOT_CACHE_MAX_ENTRIES = 10;
type CachedSnapshotEntry = {
  snapshot: SessionState;
  capturedAt: number;
};

const snapshotCache = sharedMap<CachedSnapshotEntry>("session-snapshot-cache");
const retainedSessionIds = sharedSet<string>("retained-session-snapshots");

/** Load an idle session snapshot from cache, or replay provider history and cache it. */
export async function loadSessionSnapshot(sessionId: string): Promise<SessionState> {
  // Native histories omit context usage, so a rebuild keeps the last one reported live.
  const contextUsage = snapshotCache.get(sessionId)?.snapshot.contextUsage;
  const cachedSnapshot = await getCachedSnapshot(sessionId);
  if (cachedSnapshot) return cachedSnapshot;

  const events = await readSessionHistory(sessionId);
  const artifacts = await listSessionArtifacts(sessionId);
  const snapshot: SessionState = {
    ...replaySessionHistory(events),
    artifacts,
    ...(contextUsage ? { contextUsage } : {}),
    revision: nextRevision(),
  };

  cacheSnapshot(sessionId, snapshot);
  return snapshot;
}

/** Rebuild one idle snapshot from authoritative provider history without changing retention. */
export async function refreshSessionSnapshot(sessionId: string): Promise<SessionState> {
  snapshotCache.delete(sessionId);
  return loadSessionSnapshot(sessionId);
}

/**
 * Declare the sessions whose snapshots must stay warm, replacing any previous
 * declaration. Cold sessions are loaded and every retained session keeps its
 * cache slot. A cached one is left for its next read to check. Resolves once
 * warming settles and never rejects, so callers can declare interest without
 * waiting on provider history replay.
 */
export async function retainSessionSnapshots(sessionIds: readonly string[]): Promise<void> {
  retainedSessionIds.clear();
  for (const sessionId of sessionIds) retainedSessionIds.add(sessionId);

  // Retention is declared before loading so warming a set larger than the cap
  // cannot rotate out the very snapshots it is warming.
  await Promise.all(
    sessionIds
      .filter((sessionId) => !snapshotCache.has(sessionId))
      .map((sessionId) =>
        loadSessionSnapshot(sessionId).catch((error) => {
          console.error(`Unable to warm the snapshot for session ${sessionId}:`, error);
        }),
      ),
  );
}

/** Cache a reduced session snapshot. */
export function cacheSnapshot(sessionId: string, snapshot: SessionState): void {
  snapshotCache.delete(sessionId);
  snapshotCache.set(sessionId, { snapshot, capturedAt: Date.now() });

  // Rotate out the least recently used entries until the cache fits, skipping
  // retained sessions. The cap therefore governs the transient tail.
  for (const cachedSessionId of snapshotCache.keys()) {
    if (snapshotCache.size <= SNAPSHOT_CACHE_MAX_ENTRIES) return;
    if (retainedSessionIds.has(cachedSessionId)) continue;
    snapshotCache.delete(cachedSessionId);
  }
}

/** Return a cached snapshot with current artifacts, evicting stale entries. */
export async function getCachedSnapshot(sessionId: string): Promise<SessionState | undefined> {
  const entry = snapshotCache.get(sessionId);
  if (!entry) return undefined;

  if (!(await isHistoryCurrent(sessionId, entry.capturedAt))) {
    snapshotCache.delete(sessionId);
    return undefined;
  }

  // Refresh recency so sessions the user keeps returning to stay cached.
  snapshotCache.delete(sessionId);
  snapshotCache.set(sessionId, entry);
  const artifacts = await listSessionArtifacts(sessionId);
  return { ...entry.snapshot, artifacts };
}

/** Forget a session's snapshot entirely, including any retention it was granted. */
export function evictCachedSnapshot(sessionId: string): void {
  snapshotCache.delete(sessionId);
  retainedSessionIds.delete(sessionId);
}

/** Whether a session currently occupies a cache slot (fresh or not). */
export function hasCachedSnapshot(sessionId: string): boolean {
  return snapshotCache.has(sessionId);
}
