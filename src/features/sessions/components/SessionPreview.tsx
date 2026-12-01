import { lazy, Suspense, useRef, type ReactElement } from "react";
import type { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import { PreviewCard, PreviewCardContent, PreviewCardTrigger } from "@/shared/ui/preview-card";
import { useViewport } from "@/shared/hooks/useViewport";
import { VIEWPORT_OVERLAY_BOUNDS } from "@workspace/components/overlayWindow";

const PreviewSessionPane = lazy(() =>
  import("./SessionPane").then(({ SessionPane }) => ({ default: SessionPane })),
);

/** Shows a session's live transcript while the pointer rests on its trigger. Only mouse hover
 *  opens it, never focus or a Cmd/Ctrl-hover, and pressing the trigger dismisses it. */
export function SessionPreview({
  sessionId,
  disabled = false,
  side = "right",
  align = "start",
  sideOffset = 5,
  children,
}: {
  sessionId: string;
  disabled?: boolean;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  children: ReactElement;
}) {
  const { isMobile } = useViewport();
  const enabled = !disabled && !isMobile;
  const actionsRef = useRef<PreviewCardPrimitive.Root.Actions>(null);

  function handleOpenChange(
    nextOpen: boolean,
    details: PreviewCardPrimitive.Root.ChangeEventDetails,
  ) {
    if (
      nextOpen &&
      (!enabled || details.reason !== "trigger-hover" || isModifierHover(details.event))
    ) {
      details.cancel();
    }
  }

  return (
    <PreviewCard onOpenChange={handleOpenChange} actionsRef={actionsRef}>
      <PreviewCardTrigger
        delay={750}
        closeDelay={200}
        render={children}
        onClick={() => actionsRef.current?.close()}
      />
      <PreviewCardContent
        side={side}
        align={align}
        sideOffset={sideOffset}
        className="hidden overflow-hidden p-0 md:block"
        style={VIEWPORT_OVERLAY_BOUNDS}
      >
        <SessionPreviewPane sessionId={sessionId} />
      </PreviewCardContent>
    </PreviewCard>
  );
}

/** A session's transcript as a read-only preview, loading the pane only once it's shown. */
export function SessionPreviewPane({ sessionId }: { sessionId: string }) {
  return (
    <Suspense>
      <PreviewSessionPane key={sessionId} sessionId={sessionId} mode="passive" />
    </Suspense>
  );
}

function isModifierHover(event: Event) {
  return event instanceof MouseEvent && (event.metaKey || event.ctrlKey);
}
