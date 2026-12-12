// Cron schedules in local time. Browser validation and server scheduling share one parser, so they
// always agree on what a schedule means.

import { CronExpressionParser } from "cron-parser";
import { z } from "zod";

export const cronSchema = z
  .string()
  .trim()
  .min(1)
  .refine((cron) => {
    try {
      CronExpressionParser.parse(cron);
      return true;
    } catch {
      return false;
    }
  }, "Invalid cron definition");

/** The first occurrence after `from`. */
export function nextCronOccurrence(cron: string, from: Date): Date {
  return CronExpressionParser.parse(cron, { currentDate: from }).next().toDate();
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A schedule in words, like "Weekdays at 9:00 AM", for the forms a routine takes: every hour, or
 *  one time every day, on weekdays or on one weekday. Any other schedule reads as written. */
export function cronSummary(cron: string): string {
  const { second, minute, hour, dayOfMonth, month, dayOfWeek } =
    CronExpressionParser.parse(cron).fields;
  const [at, ...minutes] = minute.values;
  if (
    second.values.some((value) => value !== 0) ||
    minutes.length ||
    !dayOfMonth.isWildcard ||
    !month.isWildcard ||
    dayOfWeek.nthDay
  )
    return cron;
  if (hour.isWildcard) return at === 0 && dayOfWeek.isWildcard ? "Every hour" : cron;
  if (hour.values.length > 1) return cron;
  const clock = hour.values[0]!;
  const time = `${clock % 12 || 12}:${String(at).padStart(2, "0")} ${clock < 12 ? "AM" : "PM"}`;
  if (dayOfWeek.isWildcard) return `Every day at ${time}`;
  const days = dayOfWeek.values;
  if (days.join() === "1,2,3,4,5") return `Weekdays at ${time}`;
  const [day] = days;
  return days.length === 1 && typeof day === "number" ? `${WEEKDAYS[day]}s at ${time}` : cron;
}
