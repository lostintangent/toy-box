import type { EntitySection } from "@/shared/entityGroup";
import type { Session } from "../../model";

type SessionTimeGroupKey = "today" | "yesterday" | "thisWeek" | "thisMonth" | "older";

const GROUP_LABELS: Record<SessionTimeGroupKey, string> = {
  today: "Today",
  yesterday: "Yesterday",
  thisWeek: "This Week",
  thisMonth: "This Month",
  older: "Older",
};

/**
 * Splits sessions into the sidebar's date sections, newest period first, keeping their order
 * within each. Today leads even when empty, so the list leaves only Today untitled at its top.
 */
export function groupSessionsByTime(
  sessions: Session[],
  now: Date = new Date(),
): EntitySection<Session>[] {
  return Object.entries(GROUP_LABELS).map(([timeGroup, title]) => ({
    title,
    entities: sessions.filter(({ updatedAt }) => getSessionTimeGroup(updatedAt, now) === timeGroup),
  }));
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function getSessionTimeGroup(updatedAt: Date, now: Date): SessionTimeGroupKey {
  const todayStart = startOfDay(now);
  const yesterdayStart = new Date(todayStart);
  yesterdayStart.setDate(yesterdayStart.getDate() - 1);
  const rollingWeekStart = new Date(todayStart);
  rollingWeekStart.setDate(rollingWeekStart.getDate() - 7);
  const monthStart = startOfMonth(now);
  const modified = updatedAt.getTime();

  if (modified >= todayStart.getTime()) return "today";
  if (modified >= yesterdayStart.getTime()) return "yesterday";
  if (modified >= rollingWeekStart.getTime()) return "thisWeek";
  if (modified >= monthStart.getTime()) return "thisMonth";
  return "older";
}
