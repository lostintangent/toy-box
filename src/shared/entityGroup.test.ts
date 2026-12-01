import { describe, expect, test } from "bun:test";
import { groupEntities, type EntityGroup } from "./entityGroup";

type Item = { id: string; group?: EntityGroup };

const item = (id: string, group?: EntityGroup): Item => ({ id, group });
const byAge = (rest: Item[]) => [
  { title: "New", entities: rest.filter(({ id }) => id.startsWith("new")) },
  { title: "Old", entities: rest.filter(({ id }) => id.startsWith("old")) },
];

describe("groupEntities", () => {
  test.each([
    {
      name: "keeps a list with no groups as one untitled section",
      items: [item("a"), item("b", null)],
      expected: [[undefined, ["a", "b"]]],
    },
    {
      name: "leads with Pinned and closes with a shown Archived, each in list order",
      items: [item("x", "archived"), item("p1", "pinned"), item("a"), item("p2", "pinned")],
      showArchived: true,
      expected: [
        ["Pinned", ["p1", "p2"]],
        [undefined, ["a"]],
        ["Archived", ["x"]],
      ],
    },
    {
      name: "hides archived entities unless shown",
      items: [item("x", "archived"), item("a")],
      expected: [[undefined, ["a"]]],
    },
    {
      name: "splits only the ungrouped entities, titling the first split under Pinned",
      items: [item("new-p", "pinned"), item("new-a"), item("old-a"), item("new-b")],
      groupRest: byAge,
      expected: [
        ["Pinned", ["new-p"]],
        ["New", ["new-a", "new-b"]],
        ["Old", ["old-a"]],
      ],
    },
    {
      name: "leaves the first split untitled when nothing is pinned",
      items: [item("new-a"), item("old-a")],
      groupRest: byAge,
      expected: [
        [undefined, ["new-a"]],
        ["Old", ["old-a"]],
      ],
    },
    {
      name: "keeps a later split's title when the first split is empty",
      items: [item("old-a")],
      groupRest: byAge,
      expected: [["Old", ["old-a"]]],
    },
  ])("$name", ({ items, groupRest, showArchived, expected }) => {
    expect<unknown>(
      groupEntities(items, { groupRest, showArchived }).map(({ title, entities }) => [
        title,
        entities.map(({ id }) => id),
      ]),
    ).toEqual(expected);
  });
});
