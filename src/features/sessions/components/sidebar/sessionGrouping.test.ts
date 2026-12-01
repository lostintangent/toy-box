import { describe, expect, test } from "bun:test";
import { groupEntities, type EntitySection } from "@/shared/entityGroup";
import type { Session } from "../../model";
import { groupSessionsByTime } from "./sessionGrouping";

function createSession(id: string, updatedAt: Date, group?: Session["group"]): Session {
  return {
    id,
    createdAt: updatedAt,
    updatedAt,
    title: id,
    group,
  };
}

function localDate(year: number, month: number, day: number, hour = 12): Date {
  return new Date(year, month - 1, day, hour, 0, 0, 0);
}

function summarize(sections: EntitySection<Session>[]) {
  return sections.map(({ title, entities }) => [title, entities.map(({ id }) => id)]);
}

describe("session time groups", () => {
  test("splits sessions into periods, keeping an empty Today first", () => {
    const now = localDate(2026, 2, 20, 14);

    expect(
      summarize(
        groupSessionsByTime(
          [
            createSession("yesterday-a", localDate(2026, 2, 19, 21)),
            createSession("yesterday-b", localDate(2026, 2, 19, 9)),
            createSession("this-week", localDate(2026, 2, 17, 12)),
          ],
          now,
        ),
      ),
    ).toEqual([
      ["Today", []],
      ["Yesterday", ["yesterday-a", "yesterday-b"]],
      ["This Week", ["this-week"]],
      ["This Month", []],
      ["Older", []],
    ]);
  });

  test("files older sessions under progressively broader periods", () => {
    const now = localDate(2026, 2, 20, 14);

    expect(
      summarize(
        groupSessionsByTime(
          [
            createSession("today", localDate(2026, 2, 20, 10)),
            createSession("yesterday", localDate(2026, 2, 19, 18)),
            createSession("this-week", localDate(2026, 2, 17, 12)),
            createSession("this-month", localDate(2026, 2, 3, 12)),
            createSession("older", localDate(2026, 1, 28, 12)),
          ],
          now,
        ),
      ),
    ).toEqual([
      ["Today", ["today"]],
      ["Yesterday", ["yesterday"]],
      ["This Week", ["this-week"]],
      ["This Month", ["this-month"]],
      ["Older", ["older"]],
    ]);
  });

  test("uses calendar-month and rolling-seven-day boundaries", () => {
    const filled = (sessions: Session[], now: Date) =>
      groupSessionsByTime(sessions, now)
        .filter(({ entities }) => entities.length > 0)
        .map(({ title }) => title);

    expect(
      filled(
        [
          createSession("month", localDate(2026, 2, 1, 0)),
          createSession("older", localDate(2026, 1, 31, 23)),
        ],
        localDate(2026, 2, 20, 14),
      ),
    ).toEqual(["This Month", "Older"]);
    expect(
      filled(
        [
          createSession("week", localDate(2026, 1, 31, 12)),
          createSession("older", localDate(2026, 1, 29, 12)),
        ],
        localDate(2026, 2, 6, 14),
      ),
    ).toEqual(["This Week", "Older"]);
  });
});

describe("session list sections", () => {
  const now = localDate(2026, 2, 20, 14);
  const sections = (sessions: Session[]) =>
    summarize(groupEntities(sessions, { groupRest: (rest) => groupSessionsByTime(rest, now) }));

  test("titles Today only under Pinned", () => {
    const today = createSession("today", localDate(2026, 2, 20, 10));
    const yesterday = createSession("yesterday", localDate(2026, 2, 19, 18));

    expect(sections([today, yesterday])).toEqual([
      [undefined, ["today"]],
      ["Yesterday", ["yesterday"]],
    ]);
    expect(sections([{ ...yesterday, group: "pinned" }, today])).toEqual([
      ["Pinned", ["yesterday"]],
      ["Today", ["today"]],
    ]);
  });

  test("keeps a leading Yesterday titled", () => {
    expect(sections([createSession("yesterday", localDate(2026, 2, 19, 18))])).toEqual([
      ["Yesterday", ["yesterday"]],
    ]);
  });
});
