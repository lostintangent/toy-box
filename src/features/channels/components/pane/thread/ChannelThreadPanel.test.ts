import { describe, expect, test } from "bun:test";
import { THREAD_PANE_CLASS, threadPaneLayout } from "./ChannelThreadPanel";

describe("thread pane layout", () => {
  test("a compact pane covers its transcript with the thread", () => {
    expect(threadPaneLayout("compact", false)).toBe("overlay");
    expect(threadPaneLayout("compact", true)).toBe("overlay");
    expect(THREAD_PANE_CLASS.overlay).toContain("col-span-full");
    expect(THREAD_PANE_CLASS.overlay).not.toContain("col-start-2");
  });

  test("a normal pane puts it beside the transcript once wide enough, wider with the overview docked", () => {
    expect(threadPaneLayout("normal", false)).toBe("beside");
    expect(threadPaneLayout("normal", true)).toBe("besideDocked");
    // Narrower than that, it covers the transcript as a compact pane does.
    expect(THREAD_PANE_CLASS.beside).toStartWith(THREAD_PANE_CLASS.overlay);
    expect(THREAD_PANE_CLASS.beside).toContain("@3xl/channel:col-start-2");
    expect(THREAD_PANE_CLASS.besideDocked).toContain("@5xl/channel:col-start-2");
  });
});
