import type { Session } from "../../model";

/** Keep pins visible; apply filters before limiting ungrouped results to fifty. */
export function filterSessionList(
  sessions: readonly Session[],
  filters: { query: string; hiddenProviders: readonly string[]; showExternalSessions: boolean },
): Session[] {
  const query = filters.query.trim().toLowerCase();
  let recentCount = 0;
  return sessions
    .filter(
      (session) =>
        session.group === "pinned" ||
        ((filters.showExternalSessions || !session.id.includes(":")) &&
          (!session.provider || !filters.hiddenProviders.includes(session.provider.id)) &&
          (!query || session.title?.toLowerCase().includes(query))),
    )
    .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime())
    .filter(({ group }) => group || recentCount++ < 50);
}
