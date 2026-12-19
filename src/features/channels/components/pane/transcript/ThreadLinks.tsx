import { CornerDownRight, MessageSquareText } from "lucide-react";
import {
  isChannelSystemMessage,
  type ChannelConversationMessage,
  type ChannelThread,
} from "@channels/model";
import { Button } from "@/shared/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { cn } from "@/shared/utils";
import { useChannelPane } from "../ChannelPaneContext";

/** Whether a thread holds a reply the user hasn't seen. */
export function channelThreadHasUnread({ latestSequence, seenThrough }: ChannelThread): boolean {
  return latestSequence > seenThrough;
}

/** The first line of a message, short enough to name its thread. */
export function threadTitle(message: ChannelConversationMessage): string {
  const line = message.content.split("\n").find((text) => text.trim() !== "") ?? "";
  const text = line.replace(/^#+\s*/, "").trim();
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/** Under a root, its replies and whether any are new; under a cross-posted reply, its thread, or
 *  within the thread, that it was also sent to the channel. */
export function ThreadLink({
  message,
  className,
}: {
  message: ChannelConversationMessage;
  className?: string;
}) {
  const { threads, openThread, inThread, message: find } = useChannelPane();
  if (inThread) {
    return message.alsoPostToChannel ? (
      <p className={cn("text-2xs text-muted-foreground", className)}>Also sent to channel</p>
    ) : null;
  }
  const { threadRootSequence } = message;
  if (threadRootSequence !== undefined) {
    const root = find(threadRootSequence);
    const title = root && !isChannelSystemMessage(root) ? threadTitle(root) : "";
    return (
      <button
        type="button"
        className={cn(
          "inline-flex max-w-full items-center gap-1 text-2xs text-muted-foreground hover:text-foreground",
          className,
        )}
        onClick={() => openThread(threadRootSequence)}
      >
        <CornerDownRight aria-hidden className="size-3 shrink-0" />
        <span className="shrink-0">Replied in thread</span>
        {title && <span className="truncate font-medium">{title}</span>}
      </button>
    );
  }
  const thread = threads.find(({ rootSequence }) => rootSequence === message.sequence);
  if (!thread) return null;
  const unread = channelThreadHasUnread(thread);
  const replies = `${thread.replyCount} ${thread.replyCount === 1 ? "reply" : "replies"}`;
  return (
    <button
      type="button"
      aria-label={unread ? `${replies}, new` : replies}
      className={cn(
        "-ml-1.5 inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs hover:bg-muted",
        className,
      )}
      onClick={() => openThread(message.sequence)}
    >
      <MessageSquareText aria-hidden className="size-3.5 text-muted-foreground" />
      <span className="font-medium text-foreground">{replies}</span>
      {unread && (
        <span aria-hidden className="text-2xs font-semibold text-unread">
          New
        </span>
      )}
    </button>
  );
}

/** Opens a top-level message's thread from its toolbar, starting one when it has no replies. */
export function ReplyInThreadButton({
  message,
  className,
}: {
  message: ChannelConversationMessage;
  className?: string;
}) {
  const { openThread, inThread } = useChannelPane();
  if (inThread || message.threadRootSequence !== undefined) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button variant="ghost" size="icon-xs" />}
        className={cn("text-muted-foreground hover:text-foreground", className)}
        aria-label="Reply in thread"
        onClick={() => openThread(message.sequence)}
      >
        <MessageSquareText aria-hidden />
      </TooltipTrigger>
      <TooltipContent sideOffset={4}>Reply in thread</TooltipContent>
    </Tooltip>
  );
}
