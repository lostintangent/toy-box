import { lazy, Suspense, useRef, type ReactElement } from "react";
import type { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import { PreviewCard, PreviewCardContent, PreviewCardTrigger } from "@/shared/ui/preview-card";
import { useViewport } from "@/shared/hooks/useViewport";
import { VIEWPORT_OVERLAY_BOUNDS } from "@workspace/components/overlayWindow";
import type { SessionPaneMode } from "./CurrentSessionContext";

const PreviewSessionPane = lazy(() =>
  import("./SessionPane").then(({ SessionPane }) => ({ default: SessionPane })),
);

/** Shows a session while the pointer rests on its trigger. Only mouse hover opens it, never focus
 *  or a Cmd/Ctrl-hover, and pressing the trigger dismisses it. By default it's an overlay you can
 *  write to, which reads the session; hosts whose sessions only their owner may steer pass
 *  `passive`. */
export function SessionPreview({
  sessionId,
  mode = "overlay",
  disabled = false,
  side = "right",
  align = "start",
  sideOffset = 5,
  children,
}: {
  sessionId: string;
  mode?: Exclude<SessionPaneMode, "active">;
  disabled?: boolean;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  children: ReactElement;
}) {
  const { isMobile } = useViewport();
  const enabled = !disabled && !isMobile;
  const actionsRef = useRef<PreviewCardPrimitive.Root.Actions>(null);

  return (
    <PreviewCard
      actionsRef={actionsRef}
      onOpenChange={(open, { reason, event, cancel }) => {
        if (!open) return;
        if (!enabled || reason !== "trigger-hover" || event.metaKey || event.ctrlKey) cancel();
      }}
    >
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
        <SessionPreviewPane sessionId={sessionId} mode={mode} />
      </PreviewCardContent>
    </PreviewCard>
  );
}

/** A session's pane as a preview, loading it only once it's shown. A preview never takes focus,
 *  and a passive one is read-only. */
export function SessionPreviewPane({
  sessionId,
  mode,
}: {
  sessionId: string;
  mode: Exclude<SessionPaneMode, "active">;
}) {
  return (
    <Suspense>
      <PreviewSessionPane key={sessionId} sessionId={sessionId} mode={mode} autoFocus={false} />
    </Suspense>
  );
}
