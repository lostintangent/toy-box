import {
  // eslint-disable-next-line toy-box-react/no-manual-memoization -- TanStack Virtual treats key-extractor identity as measurement state.
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type SyntheticEvent,
} from "react";
import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import type { ChannelConversationMessage } from "@channels/model";
import { preferredScrollBehavior } from "@/shared/utils";
import { messageRowIndex, type TranscriptRow } from "./transcriptRows";

const SCROLL_KEYS = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "];

/**
 * The transcript's virtualized viewport, and where the reader looks within it. It lands once,
 * hidden until positioned: on the first unread row when there is one, otherwise at the end.
 * Afterward it follows the end while the reader is there and after the reader's own post, reveals
 * a message on demand, loading older history first when needed, and loads older history
 * as the first row comes into view. A view that shows only some messages keeps loading until the
 * first row leaves view or history ends, even when that means fetching pages it shows nothing of.
 *
 * TanStack Virtual's instance is mutable, so the compiler skips this hook and it returns only values
 * that are current for the render.
 */
export function useTranscriptViewport({
  rows,
  unreadAfter,
  oldestSequence,
  loadPrevious,
  messageToShow,
}: {
  rows: readonly TranscriptRow[];
  /** Arrival read position; null means read, undefined awaits the connection's initial state. */
  unreadAfter: number | null | undefined;
  oldestSequence: number | undefined;
  loadPrevious: (throughSequence?: number) => Promise<void>;
  /** A message the pane was asked to show, which it shows once, on landing or later. */
  messageToShow?: { sequence: number };
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const getRowKey = useCallback((index: number) => rows[index]!.key, [rows]);
  // Agent runs are typically 3–5 messages, so each run is one virtual item.
  // If long runs become common, revisit row sizing and the first-row history trigger together.
  // eslint-disable-next-line react/incompatible-library -- TanStack Virtual intentionally owns its mutable instance.
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => estimatedRowHeight(rows[index]!),
    getItemKey: getRowKey,
    anchorTo: "end",
    followOnAppend: "smooth",
    scrollEndThreshold: 80,
    overscan: 6,
    gap: 20,
    paddingStart: 20,
    paddingEnd: 20,
    directDomUpdates: true,
    useAnimationFrameWithResizeObserver: true,
    useFlushSync: false,
    useScrollendEvent: true,
  });
  const followNextPostRef = useRef(false);
  const [jump] = useState(() =>
    createMessageJump(virtualizer, (sequence) =>
      messageTarget(virtualizer.scrollElement, sequence),
    ),
  );
  const landedRef = useRef(false);
  const shownRef = useRef<object>(undefined);
  const [isReady, setIsReady] = useState(rows.length === 0);
  const rowCount = rows.length;
  const virtualItems = virtualizer.getVirtualItems();
  const firstVirtualIndex = virtualItems[0]?.index;
  // An empty view still has its first row ahead of it, in older history.
  const showsFirstRow = rowCount === 0 || firstVirtualIndex === 0;
  const firstUnreadIndex = rows.findIndex((row) => row.divider?.unread);

  // Landing starts at the end, positioned directly so no programmatic-scroll reconciliation can
  // outlive initialization.
  useLayoutEffect(() => {
    if (isReady) return;
    const scrollElement = scrollRef.current;
    if (!scrollElement) return;

    if (
      virtualItems.at(-1)?.index === rowCount - 1 &&
      virtualizer.isAtEnd() &&
      !virtualizer.isScrolling
    ) {
      setIsReady(true);
      return;
    }

    scrollElement.scrollTop = scrollElement.scrollHeight;
  }, [isReady, rowCount, virtualItems, virtualizer]);

  // Landing finishes once, before it paints, where unread messages begin. A message asked for, then
  // or later, is shown instead.
  useLayoutEffect(() => {
    if (!isReady || unreadAfter === undefined) return;
    const landing = !landedRef.current;
    landedRef.current = true;
    if (messageToShow && messageToShow !== shownRef.current) {
      shownRef.current = messageToShow;
      const behavior = landing ? "instant" : preferredScrollBehavior();
      jump.show(messageToShow.sequence, rows, loadPrevious, behavior);
    } else if (landing && firstUnreadIndex >= 0) {
      virtualizer.scrollToIndex(firstUnreadIndex, { align: "start" });
    }
  }, [
    firstUnreadIndex,
    isReady,
    unreadAfter,
    virtualizer,
    jump,
    rows,
    loadPrevious,
    messageToShow,
  ]);

  // The reader's own post always forms a new row.
  useLayoutEffect(() => {
    if (!followNextPostRef.current) return;
    followNextPostRef.current = false;
    virtualizer.scrollToEnd({ behavior: preferredScrollBehavior() });
  }, [rowCount, virtualizer]);

  // A history page may reveal the target or shift the row we're scrolling to.
  useLayoutEffect(() => jump.resume(rows), [jump, rows]);

  useEffect(() => {
    if (isReady && showsFirstRow && oldestSequence !== undefined && oldestSequence > 1) {
      void loadPrevious();
    }
  }, [showsFirstRow, isReady, oldestSequence, loadPrevious]);

  return {
    scrollRef,
    containerRef: virtualizer.containerRef,
    measureElement: virtualizer.measureElement,
    virtualItems,
    /** Landed, so the transcript can show. */
    isReady,
    isAtEnd: virtualizer.isAtEnd(),
    cancelJump: ({ nativeEvent }: SyntheticEvent) => {
      if (nativeEvent instanceof KeyboardEvent && !SCROLL_KEYS.includes(nativeEvent.key)) return;
      jump.cancel();
    },
    scrollToEnd: () => {
      jump.cancel();
      virtualizer.scrollToEnd({ behavior: preferredScrollBehavior() });
    },
    /** Follows the reader's next post to the end, even when they've scrolled away. */
    followNextPost: () => {
      jump.cancel();
      followNextPostRef.current = true;
    },
    /** Reveals a user's or agent's message, loading older history through it first when needed. */
    showMessage: (sequence: number) =>
      jump.show(sequence, rows, loadPrevious, preferredScrollBehavior()),
  };
}

/** A row's height before it's measured: a message apiece, taller with attachments. */
function estimatedRowHeight(row: TranscriptRow): number {
  const messageHeight = ({ attachments }: ChannelConversationMessage) =>
    100 + (attachments?.length ? 96 : 0);
  switch (row.type) {
    case "user":
      return messageHeight(row.message);
    case "agent":
      return row.entries.reduce((height, { message }) => height + messageHeight(message), 0);
    case "system":
      return 20;
  }
}

/** Only the latest jump can resume from history or highlight a message on arrival. */
export function createMessageJump(
  virtualizer: Pick<
    Virtualizer<HTMLDivElement, Element>,
    "scrollToIndex" | "scrollToOffset" | "cancelScroll"
  >,
  locate: (sequence: number) => ReturnType<typeof messageTarget>,
) {
  let destination: { sequence: number; index: number; behavior: "smooth" | "instant" } | undefined;
  let tint: Pick<Animation, "cancel"> | undefined;

  function cancel() {
    tint?.cancel();
    tint = undefined;
    if (!destination) return;
    destination = undefined;
    virtualizer.cancelScroll();
  }

  function resume(rows: readonly TranscriptRow[]) {
    if (!destination) return;
    const { sequence, behavior } = destination;
    const index = messageRowIndex(rows, sequence);
    if (index < 0 || index === destination.index) return;

    // A history prepend can move the destination while the previous command is settling.
    const jump = { sequence, index, behavior };
    destination = jump;
    function land(reached: boolean, adjust = true) {
      if (destination !== jump) return;
      const target = reached && locate(sequence);
      if (target && !target.visible && adjust) {
        virtualizer.scrollToOffset(target.offset, { behavior, onSettled: (ok) => land(ok, false) });
        return;
      }
      destination = undefined;
      if (target && target.visible) tint = target.highlight(behavior === "instant");
    }
    // An index follows changing row measurements. A long run can still put its
    // requested message outside the viewport, even with the row centered.
    virtualizer.scrollToIndex(index, { align: "center", behavior, onSettled: land });
  }

  return {
    resume,
    cancel,
    show(
      sequence: number,
      rows: readonly TranscriptRow[],
      loadPrevious: (sequence: number) => void,
      behavior: "smooth" | "instant",
    ) {
      cancel();
      destination = { sequence, behavior, index: -1 };
      resume(rows);
      if (destination.index < 0) loadPrevious(sequence);
    },
  };
}

function messageTarget(root: HTMLElement | null, sequence: number) {
  const element = root?.querySelector(`[data-sequence="${sequence}"]`);
  if (!root || !element) return;
  const rect = element.getBoundingClientRect();
  const top = rect.top - root.getBoundingClientRect().top;
  const tint = "color-mix(in srgb, var(--accent) 20%, transparent)";
  return {
    offset: root.scrollTop + top - 32,
    visible: top >= 0 && (top + rect.height <= root.clientHeight || top <= 32),
    highlight(still: boolean): Pick<Animation, "cancel"> {
      return element.animate(
        {
          backgroundColor: [tint, "transparent"],
          boxShadow: [`0 0 0 4px ${tint}`, "0 0 0 4px transparent"],
          borderRadius: ["12px", "12px"],
        },
        { duration: 1250, easing: still ? "step-end" : "ease-in" },
      );
    },
  };
}
