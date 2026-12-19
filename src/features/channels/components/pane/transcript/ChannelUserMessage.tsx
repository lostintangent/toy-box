import { AgentMentionMarkdown } from "@channels/components/agents/AgentMentionMarkdown";
import { type ChannelConversationMessage } from "@channels/model";
import { UserMessage } from "@/shared/messages/UserMessage";
import { ClockTime } from "@/shared/ui/clock-time";
import { BookmarkToggle } from "../ChannelBookmarks";
import { ChannelReactions } from "./ChannelReactions";
import { ReplyInThreadButton, ThreadLink } from "./ThreadLinks";

/** The user's message, shown as in a session, with the reactions agents gave it. */
export function ChannelUserMessage({ message }: { message: ChannelConversationMessage }) {
  return (
    <div data-sequence={message.sequence}>
      <UserMessage
        message={message}
        time={<ClockTime className="text-xs text-muted-foreground" date={message.timestamp} />}
        extraActions={
          <>
            <ChannelReactions message={message} className="mr-1" />
            <ReplyInThreadButton message={message} />
            <BookmarkToggle sequence={message.sequence} />
          </>
        }
      >
        <AgentMentionMarkdown content={message.content} onAccent />
      </UserMessage>
      <div className="flex justify-end empty:hidden">
        <ThreadLink message={message} />
      </div>
    </div>
  );
}
