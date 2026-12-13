import { useEffect, useEffectEvent, useRef, useState, type ReactElement } from "react";
import { ChannelInbox } from "@channels/components/ChannelInbox";
import type { ChannelCatalogEntry } from "@channels/model";
import { useViewport } from "@/shared/hooks/useViewport";
import { PreviewCard, PreviewCardContent, PreviewCardTrigger } from "@/shared/ui/preview-card";

/** On desktop, resting on a Channel's row or rail avatar shows its inbox beside it. Clicking still
 *  opens the Channel, and showing its inbox never reads it. A phone has no hover, so its rows only
 *  open Channels, and the Inbox pane shows their inboxes. */
export function ChannelInboxCard({
  channel,
  onOpenChange,
  children,
}: {
  channel: ChannelCatalogEntry;
  onOpenChange?: (open: boolean) => void;
  children: ReactElement;
}) {
  const { isMobile } = useViewport();
  const [open, setOpen] = useState(false);
  // Once open, the card keeps the height it opened at, so new messages scroll inside it rather than
  // moving the writer's caret.
  const [maxHeight, setMaxHeight] = useState<string>();
  const popup = useRef<HTMLDivElement>(null);
  // Let the list go again even when a filter or deletion removes the open row.
  const notify = useEffectEvent((shown: boolean) => onOpenChange?.(shown));
  useEffect(() => {
    if (!open) return;
    notify(true);
    return () => notify(false);
  }, [open]);

  if (isMobile) return children;
  return (
    <PreviewCard
      open={open}
      onOpenChange={(next) => setOpen(next)}
      onOpenChangeComplete={(shown) =>
        setMaxHeight(
          shown && popup.current
            ? `min(var(--available-height), max(16rem, ${popup.current.offsetHeight}px))`
            : undefined,
        )
      }
    >
      <PreviewCardTrigger delay={400} render={children} />
      <PreviewCardContent
        ref={popup}
        aria-label={`${channel.name} inbox`}
        side="right"
        sideOffset={5}
        align="start"
        style={{ maxHeight }}
        className="flex max-h-[min(38rem,var(--available-height))] w-[min(27rem,var(--available-width))] flex-col gap-2 rounded-xl p-3 pt-2"
      >
        <ChannelInbox channel={channel} onDone={() => setOpen(false)} />
      </PreviewCardContent>
    </PreviewCard>
  );
}
