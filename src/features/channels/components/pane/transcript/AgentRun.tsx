import { useRef } from "react";
import { Check, Reply } from "lucide-react";
import { AgentAvatar } from "@channels/components/agents/AgentAvatar";
import { AgentMentionMarkdown } from "@channels/components/agents/AgentMentionMarkdown";
import type { ChannelAgentIdentity } from "@channels/model";
import { AgentFilmstrip, RequestCard, bubbleClassName } from "@channels/components/RequestCard";
import { CopyControl } from "@/shared/messages/CopyControl";
import { Button } from "@/shared/ui/button";
import { ClockTime } from "@/shared/ui/clock-time";
import { Separator } from "@/shared/ui/separator";
import { ShowMore, useShowMore } from "@/shared/ui/show-more";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { RunningIndicator } from "@/shared/ui/running-indicator";
import { cn } from "@/shared/utils";
import { BookmarkToggle } from "../ChannelBookmarks";
import { useChannelPane } from "../ChannelPaneContext";
import { ChannelReactions } from "./ChannelReactions";
import { ReplyInThreadButton, ThreadLink } from "./ThreadLinks";
import type { AgentRunEntry, ChannelRequestState } from "./transcriptRows";

/** One agent's consecutive messages under a single avatar. */
export function AgentRun({
  agentId,
  entries,
}: {
  agentId: string;
  entries: readonly AgentRunEntry[];
}) {
  const agent = useChannelPane().agent(agentId);

  return (
    <article className="flex gap-3">
      <AgentAvatar agent={agent} />
      <div className="min-w-0 max-w-full space-y-2 @md:max-w-[80%]">
        {entries.map((entry) => (
          <AgentMessage key={entry.message.id} entry={entry} agent={agent} />
        ))}
      </div>
    </article>
  );
}

function AgentMessage({
  entry: { message, body, startsRun, addressee, request, showHeader, collapsible },
  agent,
}: {
  entry: AgentRunEntry;
  agent: ChannelAgentIdentity;
}) {
  const { reply, answer, answersRequest, bookmarks } = useChannelPane();
  const textRef = useRef<HTMLDivElement>(null);
  const { collapsed, clamped, toggle } = useShowMore(textRef, message.content, collapsible);
  const pending = request === "pending";
  const bookmarked = bookmarks.includes(message.sequence);
  // The toolbar shows on hover, or at rest with only the filled toggle while bookmarked.
  const onHover = bookmarked ? "hidden group-focus-within/entry:flex group-hover/entry:flex" : "";

  return (
    <div className="group/entry" data-sequence={message.sequence}>
      {showHeader && (
        <div className="mb-1 flex h-4.5 min-w-0 items-center gap-2 text-xs">
          {startsRun && (
            <span className={cn("shrink-0 font-semibold", agent.deleted && "italic")}>
              {agent.name}
            </span>
          )}
          {addressee && (
            <span className="min-w-0 truncate text-muted-foreground">→ {addressee}</span>
          )}
          <ClockTime className="shrink-0 text-2xs text-muted-foreground" date={message.timestamp} />
          {request && <RequestTag state={request} />}
        </div>
      )}
      {(message.content || pending) && (
        <div className="relative">
          {pending ? (
            <RequestCard message={message} onReply={answer} answersRequest={answersRequest}>
              {body && <AgentMentionMarkdown content={body} />}
            </RequestCard>
          ) : (
            <div className={bubbleClassName}>
              <div
                ref={textRef}
                className={cn(
                  collapsed && "max-h-40 overflow-hidden",
                  clamped &&
                    "[mask-image:linear-gradient(to_bottom,black_40%,transparent_calc(100%_-_1.5rem))]",
                )}
              >
                <AgentMentionMarkdown content={body} />
              </div>
              {/* Collapsed, the toggle floats over the faded end; expanded, it closes the text. */}
              {toggle && (
                <ShowMore
                  {...toggle}
                  className={cn(clamped && "absolute bottom-2 left-3.5 mt-0")}
                />
              )}
            </div>
          )}
          <div
            className={cn(
              "pointer-events-none absolute -top-3 right-2 flex items-center gap-0.5 rounded-md border bg-background p-0.5 opacity-0 shadow-sm transition-opacity group-focus-within/entry:pointer-events-auto group-focus-within/entry:opacity-100 group-hover/entry:pointer-events-auto group-hover/entry:opacity-100",
              bookmarked && "pointer-events-auto opacity-100",
            )}
          >
            {!agent.deleted && (
              <Tooltip>
                <TooltipTrigger
                  render={<Button variant="ghost" size="icon-xs" />}
                  className={cn("text-muted-foreground hover:text-foreground", onHover)}
                  aria-label={`Reply to ${agent.name}`}
                  onClick={() => reply(agent)}
                >
                  <Reply aria-hidden />
                </TooltipTrigger>
                <TooltipContent sideOffset={4}>Reply</TooltipContent>
              </Tooltip>
            )}
            <ReplyInThreadButton message={message} className={onHover} />
            <CopyControl content={message.content} className={onHover} />
            <Separator orientation="vertical" className={cn("mx-0.5 h-4!", onHover)} />
            <BookmarkToggle sequence={message.sequence} />
          </div>
        </div>
      )}
      {!pending && <AgentFilmstrip attachments={message.attachments} />}
      <ThreadLink message={message} className="mt-1" />
      <ChannelReactions message={message} className="mt-2" />
    </div>
  );
}

function RequestTag({ state }: { state: ChannelRequestState }) {
  return state === "pending" ? (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-waiting/4 py-px pr-2 pl-0.5 text-2xs font-medium text-waiting dark:bg-waiting/10">
      <RunningIndicator waiting className="size-3.5" />
      Needs your reply
    </span>
  ) : (
    <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
      <Check className="size-3" />
      Replied
    </span>
  );
}
