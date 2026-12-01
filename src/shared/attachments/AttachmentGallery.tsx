import { useRef, useState, type ReactNode } from "react";
import { useHotkey } from "@tanstack/react-hotkeys";
import { ChevronLeft, ChevronRight, ImageIcon, Play, X } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { Carousel, useCarousel } from "motion-plus/react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { cn } from "@/shared/utils";
import type { Attachment, AttachmentReference } from "./model";

export const attachmentPillClassName =
  "inline-flex h-7 max-w-48 shrink-0 items-center gap-1.5 rounded-md border bg-background px-1 text-xs text-muted-foreground";

/** Presents an attachment collection and opens any image or video in the shared viewer. */
export function AttachmentGallery({
  attachments,
  variant = "thumbnails",
  onRemove,
}: {
  attachments: readonly (Attachment | AttachmentReference)[];
  /** The user's own messages show square thumbnails, while agents' messages show a filmstrip that
   *  keeps each image's shape so screenshots read in place. Drafts show removable pills, and queued
   *  messages a one-line summary. */
  variant?: "thumbnails" | "filmstrip" | "pills" | "summary";
  onRemove?: (index: number) => void;
}) {
  const previews = attachments.map((attachment, index) => {
    const video = attachment.mimeType.startsWith("video/");
    const src = "url" in attachment ? attachment.url : toDataUrl(attachment);
    // Safari paints no first frame from metadata alone. A served video's media fragment makes it
    // paint one, while a data URL, which can't take a fragment there, is already here to load whole.
    const local = src?.startsWith("data:") ?? false;
    return {
      label: "url" in attachment ? attachment.name : `${video ? "Video" : "Image"} ${index + 1}`,
      src: video && src && !local ? `${src}#t=0.1` : src,
      preload: local ? ("auto" as const) : ("metadata" as const),
      video,
    };
  });
  const media = previews.filter((preview) => preview.src !== undefined);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [pillKey] = useState(() => {
    const keys = new WeakMap<object, number>();
    let nextKey = 0;
    return (attachment: object) => {
      let key = keys.get(attachment);
      if (key === undefined) {
        key = nextKey;
        nextKey += 1;
        keys.set(attachment, key);
      }
      return key;
    };
  });
  const dialogRef = useRef<HTMLDivElement>(null);

  const trigger = (index: number, className: string, children: ReactNode) => {
    const preview = previews[index]!;
    return (
      <DialogTrigger
        key={index}
        type="button"
        disabled={!preview.src}
        onClick={() => setSelectedIndex(Math.max(0, media.indexOf(preview)))}
        aria-label={`Preview ${variant === "summary" ? "images" : preview.label}`}
        className={className}
      >
        {children}
      </DialogTrigger>
    );
  };
  const thumbnail = (index: number, className: string) => {
    const { label, src, preload, video } = previews[index]!;
    if (!src) return <ImageIcon className={cn("text-muted-foreground", className)} />;
    if (!video) return <img src={src} alt={label} className={cn("object-cover", className)} />;
    return (
      <>
        <video
          src={src}
          preload={preload}
          muted
          playsInline
          className={cn("object-cover", className)}
        />
        <span className="absolute inset-0 m-auto flex size-8 max-h-full max-w-full items-center justify-center rounded-full bg-black/50">
          <Play className="size-1/2 fill-white text-white" />
        </span>
      </>
    );
  };

  return (
    <Dialog>
      {variant === "summary" && previews.length > 0 ? (
        trigger(
          0,
          "inline-flex h-5 shrink-0 items-center gap-1 rounded border bg-background px-1 text-2xs text-muted-foreground hover:text-foreground",
          <>
            {thumbnail(0, "size-3 rounded-[2px]")}
            {previews.length} {previews.length === 1 ? "image" : "images"}
          </>,
        )
      ) : variant === "pills" ? (
        <AnimatePresence initial={false} mode="popLayout">
          {previews.map((preview, index) => (
            <m.span
              key={pillKey(attachments[index]!)}
              layout="position"
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className={attachmentPillClassName}
            >
              {trigger(
                index,
                "flex min-w-0 items-center gap-1.5",
                <>
                  <span className="relative size-5 shrink-0 overflow-hidden rounded-sm">
                    {thumbnail(index, "size-full")}
                  </span>
                  <span className="truncate">{preview.label}</span>
                </>,
              )}
              {onRemove && (
                <button
                  type="button"
                  aria-label={`Remove ${preview.label.toLowerCase()}`}
                  className="rounded-sm p-0.5 hover:bg-accent/50 hover:text-foreground"
                  onClick={() => onRemove(index)}
                >
                  <X className="size-3" />
                </button>
              )}
            </m.span>
          ))}
        </AnimatePresence>
      ) : (
        previews.map((preview, index) =>
          trigger(
            index,
            cn(
              "relative flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted transition-colors",
              variant === "filmstrip" ? "h-22 min-w-12" : "size-12",
              preview.src && "hover:border-accent",
            ),
            thumbnail(
              index,
              !preview.src
                ? "size-5"
                : variant === "filmstrip"
                  ? "h-full w-auto min-w-full max-w-40"
                  : "size-full",
            ),
          ),
        )
      )}
      {media.length > 0 && (
        <DialogContent
          ref={dialogRef}
          initialFocus={dialogRef}
          aria-describedby={undefined}
          // `grid-rows-1` here and `min-h-0` on each slide stop a tall image's natural height from
          // growing the shared slide height, which would push every other image off-center.
          className="h-[85vh] w-[90vw] max-w-5xl grid-rows-1 border-0 bg-transparent p-0 sm:max-w-5xl"
          showCloseButton={false}
        >
          <Carousel
            aria-label="Message attachments"
            className="size-full"
            items={media.map(({ label, src, preload, video }, index) =>
              video ? (
                // Native video controls cannot live inside the click-to-close button, so it fills
                // the slide behind the video.
                <div
                  // eslint-disable-next-line react/no-array-index-key -- each occurrence in the immutable message has its own carousel position
                  key={index}
                  className="relative flex size-full min-h-0 items-center justify-center"
                >
                  <DialogClose
                    type="button"
                    aria-label={`Close preview of ${label}`}
                    className="absolute inset-0"
                  />
                  <video
                    src={src}
                    aria-label={label}
                    controls
                    playsInline
                    preload={preload}
                    className="relative max-h-full max-w-full rounded-lg"
                  />
                </div>
              ) : (
                <DialogClose
                  // eslint-disable-next-line react/no-array-index-key -- each occurrence in the immutable message has its own carousel position
                  key={index}
                  type="button"
                  aria-label={`Close preview of ${label}`}
                  className="flex size-full min-h-0 items-center justify-center"
                >
                  <img
                    src={src}
                    alt={label}
                    draggable={false}
                    className="max-h-full max-w-full rounded-lg object-contain select-none"
                  />
                </DialogClose>
              ),
            )}
            itemSize="fill"
            align="stretch"
            gap={0}
            loop={false}
            page={selectedIndex}
          >
            <AttachmentCarouselControls media={media} />
          </Carousel>
        </DialogContent>
      )}
    </Dialog>
  );
}

function AttachmentCarouselControls({ media }: { media: { label: string }[] }) {
  const { currentPage, totalPages, nextPage, prevPage, isNextActive, isPrevActive } = useCarousel();
  const selected = media[currentPage] ?? media[0]!;

  // Document-wide capture, because Base UI's popup stops arrows from bubbling and focus falls to the
  // body when a nav button disables. These controls mount only while the modal is open.
  useHotkey("ArrowLeft", prevPage, { capture: true });
  useHotkey("ArrowRight", nextPage, { capture: true });

  return (
    <>
      <DialogTitle className="sr-only">{selected.label}</DialogTitle>
      {totalPages > 1 && (
        <>
          <Button
            type="button"
            variant="accent"
            size="icon"
            aria-label="Previous attachment"
            disabled={!isPrevActive}
            className="absolute top-1/2 left-2 -translate-y-1/2 rounded-full shadow-md sm:-left-12"
            onClick={prevPage}
          >
            <ChevronLeft />
          </Button>
          <Button
            type="button"
            variant="accent"
            size="icon"
            aria-label="Next attachment"
            disabled={!isNextActive}
            className="absolute top-1/2 right-2 -translate-y-1/2 rounded-full shadow-md sm:-right-12"
            onClick={nextPage}
          >
            <ChevronRight />
          </Button>
          <span
            aria-live="polite"
            className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-accent px-2 py-0.5 text-xs text-accent-foreground"
          >
            {currentPage + 1} of {totalPages}
          </span>
        </>
      )}
    </>
  );
}

function toDataUrl(attachment: Attachment): string | undefined {
  return attachment.base64 ? `data:${attachment.mimeType};base64,${attachment.base64}` : undefined;
}
