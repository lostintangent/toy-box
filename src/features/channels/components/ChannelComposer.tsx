import { AgentMentionMarkdown } from "@channels/components/agents/AgentMentionMarkdown";
import { AttachmentGallery } from "@/shared/attachments/AttachmentGallery";
import { PreviewCard, PreviewCardContent, PreviewCardTrigger } from "@/shared/ui/preview-card";
import { RunningIndicator } from "@/shared/ui/running-indicator";
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  type ReactNode,
  type RefObject,
} from "react";
import { useMutation } from "@tanstack/react-query";
import { AgentAvatar } from "@channels/components/agents/AgentAvatar";
import { AgentCompletionMenu } from "@channels/components/agents/AgentCompletionMenu";
import { agentCompletionSource } from "@channels/components/agents/agentCompletionSource";
import {
  agentHandleFromName,
  CHANNEL_ATTACHMENTS,
  channelAudienceLabel,
  resolveChannelAudience,
  type ChannelAgent,
  type ChannelCatalogEntry,
  type ChannelConversationMessage,
  type ChannelLead,
  type ChannelMember,
} from "@channels/model";
import { channelMutations } from "@channels/mutations";
import { useSavedDraft } from "@workspace/hooks/useSavedDraft";
import { Composer, ComposerSendButton } from "@/shared/composers/Composer";
import { useComposerDraft, type ComposerMessage } from "@/shared/composers/useComposerDraft";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { cn } from "@/shared/utils";

/** Starts a message from elsewhere, continuing whatever draft exists. */
export type ChannelComposerHandle = {
  /** Adds a suggested reply to the draft and focuses it. */
  compose: (suggestion: string) => void;
  /** Addresses the draft to an agent by mentioning it first. */
  reply: (agent: ChannelAgent) => void;
  /** Begins a mention, so its menu can address or add an agent. */
  mention: () => void;
};

/** Writes to a Channel from anywhere: its pane, its sidebar row, or the Inbox. Every host shares
 *  the Channel's saved draft and reads its open requests from the catalog. A thread's composer
 *  keeps a draft of its own. */
export function ChannelComposer({
  channel,
  agents: { lead, members },
  handleRef,
  autoFocus,
  tray,
  thread,
  controls,
  onShowRequest,
  onIdle,
  onSubmit,
}: {
  channel: Pick<ChannelCatalogEntry, "id" | "name" | "inbox">;
  /** The pane's full roster, or the catalog's identities, which can't be edited from the menu. */
  agents: { lead: ChannelLead; members: readonly (ChannelMember | ChannelAgent)[] };
  handleRef: RefObject<ChannelComposerHandle | null>;
  autoFocus?: boolean;
  tray?: ReactNode;
  /** The thread a reply joins, when this composes in one. */
  thread?: { rootSequence: number; alsoPostToChannel: boolean };
  /** Controls after the audience, such as a thread's cross-post toggle. */
  controls?: ReactNode;
  /** Shows the request in the pane's transcript, from an "Input needed" chip that only a pane has,
   *  since an inbox shows its requests above the composer. */
  onShowRequest?: (sequence: number) => void;
  /** A caught-up inbox dismisses after three seconds with no text or files in the composer. */
  onIdle?: () => void;
  onSubmit: (message: ComposerMessage) => Promise<unknown>;
}) {
  const request = channel.inbox.findLast(({ request }) => request);
  const draft = useComposerDraft({
    ...useSavedDraft(
      thread ? `channel:${channel.id}:thread:${thread.rootSequence}` : `channel:${channel.id}`,
    ),
    onSend: onSubmit,
    autoFocus,
    attachments: CHANNEL_ATTACHMENTS,
  });
  const idle = !!onIdle && !draft.canSubmit && !draft.attachments.pendingCount;
  const dismiss = useEffectEvent(() => onIdle?.());
  useEffect(() => {
    if (!idle) return;
    const timer = setTimeout(dismiss, 3000);
    return () => clearTimeout(timer);
  }, [idle]);

  const createMember = useMutation(channelMutations.createMember());
  // Delivery resolves the same audience, so this is exactly who the message will wake.
  const audience = resolveChannelAudience({
    content: draft.value,
    sender: { type: "user" },
    lead,
    members,
    acknowledgedRequest: Boolean(request && (!thread || thread.alsoPostToChannel)),
  });

  useImperativeHandle(handleRef, () => ({
    compose: (suggestion) => {
      draft.append({ content: suggestion });
      draft.focus();
    },
    reply: (agent) => {
      const mention = `@${agentHandleFromName(agent.name)} `;
      if (!draft.value.startsWith(mention)) draft.setValue(`${mention}${draft.value}`);
      draft.focus();
    },
    mention: () => {
      const { value } = draft;
      draft.setValue(value === "" || /\s$/.test(value) ? `${value}@` : `${value} @`);
      draft.focus();
    },
  }));

  return (
    <Composer
      draft={draft}
      tray={tray}
      completions={{
        sources: [
          agentCompletionSource({
            lead,
            members,
            createMember: (name) => createMember.mutateAsync({ channelId: channel.id, name }),
          }),
        ],
        menu: (completions) => <AgentCompletionMenu completions={completions} />,
      }}
      controls={
        <>
          <ChannelAudience audience={audience} agentCount={members.length + 1} />
          {request && onShowRequest && (
            <InputNeeded request={request} onShow={() => onShowRequest(request.sequence)} />
          )}
          {controls}
        </>
      }
      actions={<ComposerSendButton draft={draft} label={thread ? "Send reply" : "Send message"} />}
      label={thread ? "Thread reply" : "Channel message"}
      placeholder={
        thread
          ? "Reply in thread, or @mention an agent"
          : request
            ? `Reply to ${lead.name}, or @mention an agent`
            : `Message #${channel.name}, or @mention an agent`
      }
    />
  );
}

/** Who the draft will wake. Mentions that match no agent leave a posted message unheard. */
function ChannelAudience({
  audience,
  agentCount,
}: {
  audience: readonly ChannelAgent[];
  agentCount: number;
}) {
  const summary =
    audience.length === 0
      ? "No agent matches these mentions"
      : `Wakes ${audience.map(({ name }) => name).join(", ")}`;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            aria-label={summary}
            className={cn(
              "inline-flex h-6 min-w-0 items-center gap-1.5 rounded-full bg-muted px-2 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring",
              audience.length === 0 && "bg-waiting/4 text-waiting dark:bg-waiting/10",
            )}
          />
        }
      >
        {audience.length === 0 ? (
          "No one will be notified"
        ) : (
          <>
            To
            <span className="flex shrink-0 gap-0.5">
              {audience.map((agent) => (
                <AgentAvatar key={agent.id} agent={agent} className="size-4" />
              ))}
            </span>
            <span className="truncate font-medium text-foreground">
              {channelAudienceLabel(audience, agentCount)}
            </span>
          </>
        )}
      </TooltipTrigger>
      <TooltipContent sideOffset={6}>{summary}</TooltipContent>
    </Tooltip>
  );
}

/** The lead's pending question: hovering previews it, and clicking scrolls to it. */
function InputNeeded({
  request,
  onShow,
}: {
  request: ChannelConversationMessage;
  onShow: () => void;
}) {
  return (
    <PreviewCard>
      <PreviewCardTrigger
        render={<button type="button" />}
        onClick={onShow}
        className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs hover:bg-muted"
      >
        <RunningIndicator waiting className="size-3.5" />
        Input needed
      </PreviewCardTrigger>
      <PreviewCardContent
        side="top"
        align="start"
        className="max-h-72 w-80 overflow-y-auto text-sm"
      >
        <AgentMentionMarkdown content={request.content} />
        {request.attachments && (
          <div className="mt-2 flex flex-wrap gap-1">
            <AttachmentGallery attachments={request.attachments} />
          </div>
        )}
      </PreviewCardContent>
    </PreviewCard>
  );
}
