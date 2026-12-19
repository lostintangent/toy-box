import { createContext, useContext } from "react";
import type {
  ChannelAgent,
  ChannelAgentIdentity,
  ChannelLead,
  ChannelMember,
  ChannelMessage,
  ChannelThread,
} from "@channels/model";
import type { ChannelAgentPresence } from "@channels/model/presence";

/** The open Channel's agents, the user's bookmarks, and the drafts its transcript and overview start
 *  in the composer. */
type ChannelPane = {
  lead: ChannelLead;
  members: readonly ChannelMember[];
  /** The lead, then the members. */
  agents: readonly ChannelAgent[];
  /** The agent with this ID, or a deleted identity once it has left. */
  agent: (id: string) => ChannelAgentIdentity;
  presence: Record<string, ChannelAgentPresence>;
  /** The sequences of the messages the user bookmarked, oldest first. */
  bookmarks: readonly number[];
  bookmark: (sequence: number, bookmarked: boolean) => void;
  /** Addresses the draft to an agent by mentioning it first. */
  reply: (agent: ChannelAgent) => void;
  /** Whether a suggested reply posts at once, as it does when only one request is open. */
  answersRequest: boolean;
  /** Posts a suggested reply, or adds it to the draft when several requests are open. */
  answer: (content: string) => void;
  /** Begins a mention, so the picker can address or add an agent. */
  mention: () => void;
  /** Every thread with replies, by root sequence. */
  threads: readonly ChannelThread[];
  /** The loaded transcript message with this sequence, such as a cross-post's root. */
  message: (sequence: number) => ChannelMessage | undefined;
  /** Opens a top-level message's thread beside the transcript. */
  openThread: (rootSequence: number) => void;
  /** Within a thread, whose messages don't link to threads again. */
  inThread?: boolean;
  /** Opens the shared artifact a message's `file:` link names, or undefined when it names none. */
  openArtifactLink: (href: string) => (() => void) | undefined;
};

/** Undefined outside a Channel pane, as in the sidebar's request previews. */
export const ChannelPaneContext = createContext<ChannelPane | undefined>(undefined);

export const ChannelPaneProvider = ChannelPaneContext.Provider;

/** The open Channel's roster, available from the first render, as the lead is intrinsic. */
export function useChannelPane(): ChannelPane {
  const pane = useContext(ChannelPaneContext);
  if (!pane) throw new Error("Channel content must be rendered within a Channel pane.");
  return pane;
}
