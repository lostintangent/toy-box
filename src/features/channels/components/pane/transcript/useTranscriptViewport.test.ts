import { expect, test } from "bun:test";
import { transcriptRows } from "./transcriptRows";
import { createMessageJump } from "./useTranscriptViewport";

const rows = transcriptRows(
  [1, 2, 3].map((sequence) => ({
    id: String(sequence),
    sequence,
    timestamp: "2026-09-26T10:00:00Z",
    sender: sequence === 1 ? { type: "user" } : { type: "agent", agentId: "lead" },
    content: `Post ${sequence}`,
  })),
  { lead: { id: "lead", name: "Lead" }, members: [] },
);

function viewport(visible = true) {
  const loads: number[] = [];
  const highlights: number[] = [];
  const scrolls: { index?: number; offset?: number; settle: (reached: boolean) => void }[] = [];
  const jump = createMessageJump(
    {
      scrollToIndex: (index, options) => scrolls.push({ index, settle: options!.onSettled! }),
      scrollToOffset: (offset, options) => scrolls.push({ offset, settle: options!.onSettled! }),
      cancelScroll: () => {},
    },
    (sequence) => ({
      visible,
      offset: 540,
      highlight() {
        highlights.push(sequence);
        return { cancel: () => highlights.pop() };
      },
    }),
  );
  return {
    show: (sequence: number, loaded = rows) =>
      jump.show(sequence, loaded, (n) => loads.push(n), "smooth"),
    resume: () => jump.resume(rows),
    cancel: jump.cancel,
    reveal: () => {
      visible = true;
    },
    loads,
    scrolls,
    highlights,
  };
}

test("a jump waits for history and tints only after the scroll lands", () => {
  const { show, resume, loads, scrolls, highlights } = viewport();
  show(3, []);
  expect(loads).toEqual([3]);
  expect(scrolls).toHaveLength(0);
  resume();
  expect(highlights).toEqual([]);
  scrolls[0]!.settle(true);
  expect(highlights).toEqual([3]);
});

test("a tall run must reveal the exact message before tinting it", () => {
  const { show, scrolls, highlights, reveal } = viewport(false);
  show(3);
  scrolls[0]!.settle(true);
  expect(highlights).toEqual([]);
  expect(scrolls[1]!.offset).toBe(540);
  reveal();
  scrolls[1]!.settle(true);
  expect(highlights).toEqual([3]);
});

test("a loaded jump supersedes a waiting jump, and the reader can dismiss the tint", () => {
  const { show, resume, scrolls, highlights, cancel } = viewport();
  show(1, rows.slice(1));
  show(3, rows.slice(1));
  scrolls[0]!.settle(true);
  resume();
  expect(scrolls).toHaveLength(1);
  expect(highlights).toEqual([3]);
  cancel();
  expect(highlights).toEqual([]);
});

test("a history prepend mid-jump changes the row, not the requested message", () => {
  const { show, resume, scrolls, highlights } = viewport();
  show(3, rows.slice(1));
  resume();
  expect(scrolls.map(({ index }) => index)).toEqual([0, 1]);
  scrolls[0]!.settle(false);
  scrolls[1]!.settle(true);
  expect(highlights).toEqual([3]);
});

test("taking over during a history load or scroll leaves no tint or retry", () => {
  const { show, resume, cancel, scrolls, highlights } = viewport();
  show(1, rows.slice(1));
  cancel();
  resume();
  expect(scrolls).toHaveLength(0);
  show(3, rows.slice(1));
  scrolls[0]!.settle(false);
  resume();
  expect(scrolls).toHaveLength(1);
  expect(highlights).toEqual([]);
});
