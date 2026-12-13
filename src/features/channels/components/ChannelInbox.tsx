import { useRef, useState } from "react";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import * as model from "@channels/model";
import { channelMutations } from "@channels/mutations";
import { channelQueries } from "@channels/queries";
import { useShowChannelMessage } from "@channels/useShowChannelMessage";
import { AttachmentGallery } from "@/shared/attachments/AttachmentGallery";
import { InboxItem } from "@/shared/messages/InboxItem";
import { DoneIndicator } from "@/shared/ui/done-indicator";
import { RelativeTime } from "@/shared/ui/relative-time";
import { ScrollableFade } from "@/shared/ui/scrollable-fade";
import { generateUUID } from "@/shared/utils";
import { AgentAvatar } from "./agents/AgentAvatar";
import { AgentMentionMarkdown } from "./agents/AgentMentionMarkdown";
import { ChannelComposer, type ChannelComposerHandle } from "./ChannelComposer";
import { RequestCard } from "./RequestCard";

/** A Channel's inbox as every host shows it, the sidebar's hover card and the Inbox's tab alike:
 *  its messages, then a composer that suggestions add to and that waits for a click before taking
 *  focus. Opening it never advances the read cursor; clicking an unread message reads through it,
 *  and clicking its time shows it in the Channel. The host draws the frame around it. */
export function ChannelInbox(props: {
  channel: model.ChannelCatalogEntry;
  /** Dismisses the host once there's nothing left: a moment after "You're caught up" while the
   *  draft is empty, or right after a send from an inbox that opened empty. */
  onDone: () => void;
}) {
  const { id: channelId, inbox } = props.channel;
  const { data: members } = useSuspenseQuery({
    ...channelQueries.list,
    select: ({ members }) => members.filter((member) => member.channelId === channelId),
  });
  const composer = useRef<ChannelComposerHandle>(null);
  const post = useMutation(channelMutations.post());
  const read = useMutation(channelMutations.markRead());
  const showMessage = useShowChannelMessage();
  const empty = inbox.length === 0;
  const [hadMessages, setHadMessages] = useState(!empty);
  if (!empty && !hadMessages) setHadMessages(true);
  const caughtUp = empty && hadMessages;
  const lead = model.channelLead(channelId);
  const agents = [lead, ...members];
  const answersRequest = model.answersRequest(inbox);
  const reply = {
    answersRequest,
    disabled: post.isPending,
    onReply: answersRequest
      ? (content: string) => post.mutate({ channelId, id: generateUUID(), content })
      : (suggestion: string) => composer.current?.compose(suggestion),
  };
  return (
    <div className="flex min-h-0 flex-col gap-2">
      <ScrollableFade
        axis="vertical"
        rootClassName={hadMessages ? "flex min-h-0 flex-col text-sm" : "hidden"}
        className="px-1 data-has-overflow-y:overscroll-contain"
      >
        <AnimatePresence initial={false}>
          {inbox.map((message) => {
            const { sender, timestamp, content, attachments } = message;
            const agent =
              sender.type === "agent" && model.channelAgentIdentity(agents, sender.agentId);
            const markRead = () => read.mutate({ channelId, sequence: message.sequence });
            const body = (
              <>
                <div className="mb-1 flex items-center gap-1.5 text-xs">
                  {agent && (
                    <>
                      <AgentAvatar agent={agent} className="size-4" />
                      <span className="truncate font-semibold">{agent.name}</span>
                    </>
                  )}
                  <button
                    type="button"
                    aria-label="Show in channel"
                    className="ml-auto shrink-0 rounded-sm text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
                    onClick={() => showMessage(channelId, message.sequence)}
                  >
                    <RelativeTime date={timestamp} />
                  </button>
                </div>
                {content && (
                  <ScrollableFade
                    axis="vertical"
                    rootClassName="pointer-events-auto"
                    className="max-h-[10lh]"
                    onClick={({ currentTarget, target }) => {
                      if (message.request || !(target instanceof Element)) return;
                      // Link dialogs bubble here through React, but aren't part of the message.
                      if (currentTarget.contains(target) && !target.closest("a,button")) markRead();
                    }}
                  >
                    <AgentMentionMarkdown content={content} />
                  </ScrollableFade>
                )}
              </>
            );
            return (
              <InboxItem key={message.sequence}>
                <article className="my-1.5 wrap-anywhere">
                  {message.request ? (
                    <RequestCard message={message} {...reply}>
                      {body}
                    </RequestCard>
                  ) : (
                    <div className="relative flow-root rounded-md pl-4 hover:bg-muted/60">
                      <button
                        type="button"
                        aria-label="Mark read"
                        className="absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        onClick={markRead}
                      />
                      <span className="pointer-events-none absolute top-2 left-0 size-1.5 rounded-full bg-unread">
                        <m.span
                          className="absolute inset-0 rounded-full bg-unread motion-reduce:hidden"
                          initial={{ scale: 1, opacity: 0.5 }}
                          animate={{ scale: 3, opacity: 0 }}
                          transition={{ duration: 0.5, ease: "easeOut" }}
                        />
                      </span>
                      <div className="pointer-events-none relative [&_button]:pointer-events-auto">
                        {body}
                        {!!attachments?.length && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            <AttachmentGallery attachments={attachments} />
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </article>
              </InboxItem>
            );
          })}
          {caughtUp && (
            <InboxItem key="empty">
              <p className="flex items-center justify-center gap-1.5 py-4 text-muted-foreground">
                <DoneIndicator className="size-5" /> You’re caught up
              </p>
            </InboxItem>
          )}
        </AnimatePresence>
      </ScrollableFade>
      <ChannelComposer
        channel={props.channel}
        agents={{ lead, members }}
        handleRef={composer}
        autoFocus={false}
        onIdle={caughtUp && !post.isPending ? props.onDone : undefined}
        onSubmit={async (message) => {
          await post.mutateAsync({ ...message, channelId, id: generateUUID() });
          // With nothing to confirm, the send itself finishes the inbox.
          if (!hadMessages) props.onDone();
        }}
      />
    </div>
  );
}
