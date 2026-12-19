import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChannelConversationMessage, ChannelThread } from "@channels/model";
import { ChannelPaneProvider } from "../ChannelPaneContext";
import { ReplyInThreadButton, ThreadLink } from "./ThreadLinks";

const root: ChannelConversationMessage = {
  id: "root",
  sequence: 4,
  sender: { type: "agent", agentId: "lead" },
  content: "## Ship the thread pane\n\nDetails follow.",
  timestamp: "2026-12-19T05:00:00.000Z",
};
const reply = (sequence: number, crossPosted = false): ChannelConversationMessage => ({
  id: `reply-${sequence}`,
  sequence,
  sender: { type: "user" },
  content: "On it",
  timestamp: "2026-12-19T05:05:00.000Z",
  threadRootSequence: root.sequence,
  ...(crossPosted ? { alsoPostToChannel: true as const } : {}),
});
const thread = (seenThrough: number): ChannelThread => ({
  rootSequence: root.sequence,
  replyCount: 2,
  latestSequence: 7,
  seenThrough,
});

function render(
  node: ReactNode,
  { threads = [] as ChannelThread[], inThread = false, loaded = [root] } = {},
) {
  const pane = {
    threads,
    inThread,
    openThread: () => {},
    message: (sequence: number) => loaded.find((message) => message.sequence === sequence),
  };
  const markup = renderToStaticMarkup(
    <ChannelPaneProvider value={pane as never}>{node}</ChannelPaneProvider>,
  );
  return markup
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

describe("thread links", () => {
  test("a root shows its reply count, marked new until the thread is read through", () => {
    expect(render(<ThreadLink message={root} />, { threads: [thread(5)] })).toBe("2 replies New");
    expect(render(<ThreadLink message={root} />, { threads: [thread(7)] })).toBe("2 replies");
  });

  test("a message without replies shows no thread", () => {
    expect(render(<ThreadLink message={root} />)).toBe("");
  });

  test("a cross-posted reply links back to its thread by the root's first line", () => {
    expect(render(<ThreadLink message={reply(6, true)} />)).toBe(
      "Replied in thread Ship the thread pane",
    );
    expect(render(<ThreadLink message={reply(6, true)} />, { loaded: [] })).toBe(
      "Replied in thread",
    );
  });

  test("within the thread, only a cross-posted reply is marked, and nothing links again", () => {
    const inThread = { threads: [thread(5)], inThread: true };
    expect(render(<ThreadLink message={root} />, inThread)).toBe("");
    expect(render(<ThreadLink message={reply(6)} />, inThread)).toBe("");
    expect(render(<ThreadLink message={reply(6, true)} />, inThread)).toBe("Also sent to channel");
  });
});

describe("reply in thread", () => {
  const offers = (message: ChannelConversationMessage, inThread = false) =>
    renderToStaticMarkup(
      <ChannelPaneProvider value={{ inThread, openThread: () => {} } as never}>
        <ReplyInThreadButton message={message} />
      </ChannelPaneProvider>,
    ).includes('aria-label="Reply in thread"');

  test("a top-level message offers it, while a reply and the open thread don't", () => {
    expect(offers(root)).toBe(true);
    expect(offers(reply(6, true))).toBe(false);
    expect(offers(root, true)).toBe(false);
  });
});
