import type { EntitySection } from "@/shared/entityGroup";
import type { Session } from "../../model";

/**
 * Splits sessions into the sidebar's date sections, newest period first, keeping their order
 * within each. Today leads even when empty, so the list leaves only Today untitled at its top.
 */
export function groupSessionsByTime(
  sessions: Session[],
  now: Date = new Date(),
): EntitySection<Session>[] {
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
  // Each section starts at a local calendar cutoff. This Week is the rolling week, so it can
  // reach back past the start of This Month.
  const sections = [
    { title: "Today", start: new Date(year, month, day).getTime() },
    { title: "Yesterday", start: new Date(year, month, day - 1).getTime() },
    { title: "This Week", start: new Date(year, month, day - 7).getTime() },
    { title: "This Month", start: new Date(year, month, 1).getTime() },
    { title: "Older", start: -Infinity },
  ].map((section) => ({ ...section, entities: [] as Session[] }));

  for (const session of sessions) {
    const updatedAt = session.updatedAt.getTime();
    sections.find(({ start }) => updatedAt >= start)!.entities.push(session);
  }
  return sections.map(({ title, entities }) => ({ title, entities }));
}
