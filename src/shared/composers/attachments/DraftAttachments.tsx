import { Loader2, Plus, X } from "lucide-react";
import { AttachmentGallery, attachmentPillClassName } from "@/shared/attachments/AttachmentGallery";
import { InputGroupAddon } from "@/shared/ui/input-group";
import { cn } from "@/shared/utils";
import type { ComposerDraft } from "../useComposerDraft";

/** The composer's context row: this message's attachments and refused files, shown only while it
 *  has any. */
export function DraftAttachments({
  attachments: { items, pendingCount, refusals, isDragging, remove, dismissRefusal },
}: {
  attachments: ComposerDraft["attachments"];
}) {
  if (items.length === 0 && pendingCount === 0 && refusals.length === 0 && !isDragging) return null;

  return (
    <InputGroupAddon align="block-start" className="flex-wrap gap-1.5 px-2 pt-2 pb-0">
      <AttachmentGallery attachments={items} variant="pills" onRemove={remove} />
      {Array.from({ length: pendingCount }, (_, index) => (
        // eslint-disable-next-line react/no-array-index-key -- pending reads are interchangeable
        <span key={index} className={cn(attachmentPillClassName, "px-2")}>
          <Loader2 className="size-3.5 animate-spin" />
          Reading file
        </span>
      ))}
      {refusals.map((refusal, index) => (
        <span
          // eslint-disable-next-line react/no-array-index-key -- refusals are plain messages
          key={index}
          role="alert"
          className={cn(attachmentPillClassName, "border-destructive/50 pl-2 text-destructive")}
        >
          <span className="truncate">{refusal}</span>
          <button
            type="button"
            aria-label={`Dismiss: ${refusal}`}
            className="rounded-sm p-0.5 hover:bg-destructive/10"
            onClick={() => dismissRefusal(index)}
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
      {isDragging && (
        <span className={cn(attachmentPillClassName, "border-dashed border-ring px-2 text-ring")}>
          <Plus className="size-3.5" />
          Drop to attach
        </span>
      )}
    </InputGroupAddon>
  );
}
