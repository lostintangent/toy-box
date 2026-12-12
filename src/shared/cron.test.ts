import { expect, test } from "bun:test";
import { cronSummary } from "./cron";

test("a routine's schedule reads in words, as ToyBoxKit's RoutineSchedule has shown it", () => {
  const cases = [
    ["0 9 * * 1-5", "Weekdays at 9:00 AM"],
    ["0 0 * * *", "Every day at 12:00 AM"],
    ["5 12 * * *", "Every day at 12:05 PM"],
    ["30 14 * * *", "Every day at 2:30 PM"],
    ["0 9 * * 1", "Mondays at 9:00 AM"],
    ["0 * * * *", "Every hour"],
  ];
  expect(cases.map(([cron]) => [cron, cronSummary(cron!)])).toEqual(cases);
});

test("any other schedule reads as written", () => {
  const literal = [
    "*/15 * * * *",
    "15 * * * *",
    "0 * * * 1",
    "0 */2 * * *",
    "0 9 1 * *",
    "0 9 * JAN *",
    "0 9 * * MON#2",
    "0 9 * * 5L",
    "0 9 * * 0,6",
    "30 0 9 * * *",
  ];
  expect(literal.map(cronSummary)).toEqual(literal);
});
