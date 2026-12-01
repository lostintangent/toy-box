import { expect, test } from "bun:test";
import type { Session } from "../../model";
import { filterSessionList } from "./sessionFilters";

const session = (id: string, provider: string, modified: number): Session => ({
  id,
  provider: { id: provider },
  title: `${provider} session`,
  createdAt: new Date(0),
  updatedAt: new Date(modified),
});
const filters = { showExternalSessions: true, hiddenProviders: [], query: "" };

test("provider and source filters compose without changing the catalog", () => {
  const sessions = [
    session("11111111-1111-4111-8111-111111111111", "copilot", 1),
    session("22222222-2222-4222-8222-222222222222", "codex", 2),
    session("codex:external", "codex", 3),
  ];
  expect(
    filterSessionList(sessions, {
      ...filters,
      showExternalSessions: false,
      hiddenProviders: ["copilot"],
      query: " CODEX ",
    }).map(({ id }) => id),
  ).toEqual(["22222222-2222-4222-8222-222222222222"]);
  expect(
    filterSessionList(sessions, { ...filters, hiddenProviders: ["codex", "copilot"] }),
  ).toEqual([]);
  expect(sessions.map(({ id }) => id)).toEqual([
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
    "codex:external",
  ]);
});

test("matching sessions remain reachable beyond fifty newer sessions from another provider", () => {
  const older = session("11111111-1111-4111-8111-111111111111", "copilot", 0);
  const sessions = [
    older,
    ...Array.from({ length: 60 }, (_, i) => session(`codex:${i}`, "codex", i + 1)),
  ];
  expect(filterSessionList(sessions, { ...filters, hiddenProviders: ["codex"] })).toEqual([older]);
  expect(filterSessionList(sessions, filters)).toHaveLength(50);
  expect(filterSessionList(sessions, filters)[0]?.id).toBe("codex:59");
});

test("all pinned sessions stay visible outside the fifty matching recent results", () => {
  const pins = [session("codex:old-pin", "codex", 0), session("other-pin", "copilot", 0)].map(
    (pin) => ({ ...pin, group: "pinned" as const }),
  );
  const recent = Array.from({ length: 250 }, (_, i) => session(`recent-${i}`, "copilot", i + 1));
  const visible = filterSessionList([...pins, ...recent], {
    ...filters,
    query: "copilot",
    hiddenProviders: ["codex"],
    showExternalSessions: false,
  });

  expect(visible).toHaveLength(52);
  expect(visible.slice(0, 50)).toEqual(recent.slice(-50).reverse());
  expect(visible.slice(-2)).toEqual(pins);
});

test("archived sessions are filtered but kept outside the fifty", () => {
  const archived = [
    session("archived-copilot", "copilot", 0),
    session("archived-codex", "codex", 0),
  ].map((archived) => ({ ...archived, group: "archived" as const }));
  const recent = Array.from({ length: 60 }, (_, i) => session(`recent-${i}`, "copilot", i + 1));
  const newest = recent.slice(-50).reverse();

  expect(
    filterSessionList([...archived, ...recent], { ...filters, hiddenProviders: ["codex"] }),
  ).toEqual([...newest, archived[0]]);
});

test("text search finds older matches throughout the retained history before clipping", () => {
  const sessions = Array.from({ length: 250 }, (_, i) => ({
    ...session(`session-${i}`, "codex", i),
    title: i === 0 ? "An older matching conversation" : "Recent conversation",
  }));

  expect(filterSessionList(sessions, { ...filters, query: "older matching" })).toEqual([
    sessions[0]!,
  ]);
});
