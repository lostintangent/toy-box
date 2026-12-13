import { describe, expect, test } from "bun:test";
import type { SavedDraft } from "@workspace/model/state/drafts";
import { createDraftEdits, shouldAdoptSavedDraft } from "./useSavedDraft";

function draft(text: string, origin: string): SavedDraft {
  return { text, origin, updatedAt: Date.now() };
}

describe("saved draft adoption", () => {
  test("another client's newer draft replaces an edit, but this tab's own echo doesn't", () => {
    const origin = "client-a";
    const base = draft("before", "client-b");

    expect(shouldAdoptSavedDraft(draft("remote edit", "client-b"), base, origin)).toBe(true);
    expect(shouldAdoptSavedDraft(draft("", "client-b"), base, origin)).toBe(true);
    expect(shouldAdoptSavedDraft(draft("own echo", origin), base, origin)).toBe(false);
    expect(shouldAdoptSavedDraft(null, base, origin)).toBe(false);
  });

  test("an edit keeps the saved draft it started from", () => {
    const base = draft("Prior draft", "client-b");

    expect(shouldAdoptSavedDraft(base, base, "client-a")).toBe(false);
    expect(shouldAdoptSavedDraft({ ...base }, base, "client-a")).toBe(false);
  });
});

test("composers on one key share an edit until the last one leaves", () => {
  const edits = createDraftEdits();
  const saved: string[] = [];
  const save = (text: string) => saved.push(text);
  const releasePane = edits.subscribe("channel:shared", () => {});
  const releasePopover = edits.subscribe("channel:shared", () => {});

  edits.edit("channel:shared", "Phone first", null, save);
  edits.edit("channel:shared", `${edits.get("channel:shared")!.text}\n\nAdd a still`, null, save);
  releasePane();
  expect(edits.get("channel:shared")?.text).toBe("Phone first\n\nAdd a still");
  releasePopover();

  expect(saved).toEqual(["Phone first\n\nAdd a still"]);
  expect(edits.get("channel:shared")).toBeNull();
});

test("a send clears another tab's draft that arrived after this tab's last send", () => {
  const edits = createDraftEdits();
  const saved: string[] = [];
  const save = (text: string) => saved.push(text);
  let release = edits.subscribe("channel:resend", () => {});
  edits.edit("channel:resend", "First", null, save);
  edits.edit("channel:resend", "", null, save);
  release();

  release = edits.subscribe("channel:resend", () => {});
  edits.edit("channel:resend", "", draft("Second draft", "client-b"), save);
  release();

  expect(saved).toEqual(["", ""]);
});
