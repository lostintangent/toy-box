import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import type { ChannelConversationMessage } from "@channels/model";
import { AttachmentGallery } from "@/shared/attachments/AttachmentGallery";
import { Button } from "@/shared/ui/button";
import { waitingOutlineClassName } from "@/shared/ui/running-indicator";
import { cn } from "@/shared/utils";

export const bubbleClassName =
  "relative rounded-xl border bg-secondary-background px-3.5 py-2.5 text-left text-sm";

/** An open question and its suggested replies, in the transcript or an inbox. */
export function RequestCard(props: {
  message: ChannelConversationMessage;
  children: ReactNode;
  onReply: (reply: string) => void;
  answersRequest: boolean;
  disabled?: boolean;
}) {
  const { message, children, onReply, answersRequest, disabled } = props;
  return (
    <div className={cn(bubbleClassName, waitingOutlineClassName)}>
      {children}
      <AgentFilmstrip attachments={message.attachments} />
      {message.replies && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {message.replies.map((label) => (
            <Button
              key={label}
              variant="outline"
              size="sm"
              className="h-auto min-h-8 max-w-full whitespace-normal py-1 text-left max-md:min-h-10"
              disabled={disabled}
              aria-label={`${answersRequest ? "Send" : "Add to reply"}: ${label}`}
              onClick={() => onReply(label)}
            >
              <span className="min-w-0 wrap-anywhere">{label}</span>
              {!answersRequest && <Plus className="size-3.5 text-waiting" />}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

export function AgentFilmstrip({ attachments }: Pick<ChannelConversationMessage, "attachments">) {
  return attachments?.length ? (
    <div className="mt-2 flex flex-wrap gap-1.5">
      <AttachmentGallery attachments={attachments} variant="filmstrip" />
    </div>
  ) : null;
}
