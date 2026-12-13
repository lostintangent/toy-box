import { createContext, use, useRef, type RefObject } from "react";
import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";

import { cn } from "@/shared/utils";

const PreviewCardPositioner = createContext<RefObject<HTMLDivElement | null> | null>(null);

function PreviewCard({ onOpenChange, ...props }: PreviewCardPrimitive.Root.Props) {
  const positioner = useRef<HTMLDivElement>(null);
  return (
    <PreviewCardPositioner value={positioner}>
      <PreviewCardPrimitive.Root
        data-slot="preview-card"
        onOpenChange={(open, details) => {
          // Once you're writing in the card, a drifting pointer doesn't close it.
          const writing = positioner.current?.contains(document.activeElement);
          if (!open && details.reason === "trigger-hover" && writing) details.cancel();
          else onOpenChange?.(open, details);
        }}
        {...props}
      />
    </PreviewCardPositioner>
  );
}

function PreviewCardTrigger({ ...props }: PreviewCardPrimitive.Trigger.Props) {
  return <PreviewCardPrimitive.Trigger data-slot="preview-card-trigger" {...props} />;
}

type PreviewCardContentProps = PreviewCardPrimitive.Popup.Props &
  Pick<PreviewCardPrimitive.Positioner.Props, "align" | "side" | "sideOffset">;

function PreviewCardContent({
  className,
  align = "center",
  side = "bottom",
  sideOffset = 4,
  ...props
}: PreviewCardContentProps) {
  return (
    <PreviewCardPrimitive.Portal>
      <PreviewCardPrimitive.Positioner
        ref={use(PreviewCardPositioner)}
        align={align}
        side={side}
        sideOffset={sideOffset}
        className="isolate z-50"
      >
        <PreviewCardPrimitive.Popup
          data-slot="preview-card-content"
          className={cn(
            "z-50 w-64 origin-(--transform-origin) rounded-md border bg-popover p-3 text-popover-foreground shadow-md outline-none",
            "data-[side=left]:[--hinge:rotateY(-3deg)] data-[side=right]:[--hinge:rotateY(3deg)] data-[side=top]:[--hinge:rotateX(3deg)] data-[side=bottom]:[--hinge:rotateX(-3deg)]",
            "motion-safe:transition-[opacity,transform] motion-safe:duration-140 motion-safe:ease-out motion-safe:data-[starting-style]:transform-[perspective(800px)_var(--hinge)] motion-safe:data-[starting-style]:opacity-0 motion-safe:data-[ending-style]:opacity-0 motion-safe:data-[ending-style]:duration-90",
            className,
          )}
          {...props}
        />
      </PreviewCardPrimitive.Positioner>
    </PreviewCardPrimitive.Portal>
  );
}

export { PreviewCard, PreviewCardContent, PreviewCardTrigger };
