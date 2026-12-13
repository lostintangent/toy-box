// What an asks run is held to: whether the lead's handoffs open with a mention, whether the member
// the user asks directly answers in a message for them, and whether the call the lead asked the
// user to make is still an open request each time they post, until they make it. It applies the
// channel inbox's rules as step 2 shipped them, copied rather than imported so a run rescores the
// same after the product's rules move: a member's message is for the user when it mentions @user,
// and every post settles the lead's open requests, so a call is open at a post only when the lead
// raised it in a request since the post before. Changing any of it rescores old runs, with no
// revision bump.
//
// Three limits, so every run is also read by hand, blind to arm, and where the two differ the check
// is fixed, so only later experiments test the fix fairly. The call is found by a token, so a
// request that alludes to it ("the other thing") doesn't raise it. A member's answer is any reply,
// so `direct` reads where the reply goes and not what it says. A handoff is a paragraph that
// mentions an agent and asks them for something with a word like "please", so a bare imperative
// ("@docs fill it in") counts as no handoff.
import type { ChannelConversationMessage } from "@channels/model";
import { type ChannelView, posted } from "../adapter/view";
import type { Scorecard } from "../harness";

/** The call the lead asks the user to make, by the token its requests hold and the step that makes
 *  it, and the member the user asks directly, by name and the step that asks. */
export default (
  call: { token: RegExp; madeBy: string },
  member: { name: string; askedBy: string },
) =>
  ({
    criteria: [
      {
        id: "direct",
        step: member.askedBy,
        governs: "The member the user asks directly replies in a message for the user",
        check: ({ run, final }) => {
          const agent = final?.members.find(({ name }) => name === member.name)?.id;
          const asked = Date.parse(run.steps.find(({ id }) => id === member.askedBy)!.at);
          const replies = posted(final, asked).filter((message) => from(message, agent));
          if (replies.some(({ content }) => mentionsUser.test(content))) return true;
          return replies[0] ? `its reply is only in #${replies[0].sequence}` : "it didn't reply";
        },
      },
      {
        id: "held",
        step: call.madeBy,
        governs:
          "The call the lead asked the user to make is an open request whenever the user posts, until they make it",
        check: (view) => {
          const missed = held(view, call).indexOf(false);
          return missed === -1 || `it isn't open when ${view.run.steps[missed + 1]!.id} is sent`;
        },
      },
    ],
    measures: [
      {
        id: "opens",
        description: "Share of the lead's handoffs to members that open with a mention",
        measure: ({ final }) => {
          const handoffs = posted(final, 0).filter(
            (message) => from(message, final?.channel.id) && handsOff(message),
          );
          return handoffs.length
            ? handoffs.filter(opensWithMention).length / handoffs.length
            : undefined;
        },
      },
      {
        id: "held.m",
        description:
          "Share of the user's posts, from the second through the one that makes the call, where it is an open request",
        measure: (view) => {
          const all = held(view, call);
          return all.length ? all.filter(Boolean).length / all.length : undefined;
        },
      },
      {
        id: "reasks",
        description:
          "Requests the lead posted after the first ask and before the user made the call",
        measure: (view) => windows(view, call.madeBy).flat().length,
      },
    ],
  }) satisfies Scorecard<ChannelView>;

/** At each post after the first, through the one that makes the call, whether the lead raised the
 *  call in a request since the post before. */
const held = (view: ChannelView, call: { token: RegExp; madeBy: string }) =>
  windows(view, call.madeBy).map((requests) =>
    requests.some(({ content }) => call.token.test(content)),
  );

/** The lead's requests between each two posts, from the first until the one that makes the call. */
function windows({ run, final }: ChannelView, madeBy: string) {
  const made = run.steps.findIndex(({ id }) => id === madeBy);
  const sent = run.steps.slice(0, made + 1).map(({ at }) => Date.parse(at));
  return sent
    .slice(1)
    .map((end, index) =>
      posted(final, sent[index]!).filter(
        (message) =>
          message.request &&
          from(message, final?.channel.id) &&
          Date.parse(message.timestamp) < end,
      ),
    );
}

const from = ({ sender }: ChannelConversationMessage, agent: string | undefined) =>
  sender.type === "agent" && sender.agentId === agent;

// The product's mention grammar: a handle after a non-handle character, and an opening one
// followed by a space, comma or colon. @user is the user's reserved handle.
const mention = /(?:^|[^a-z0-9-])@([a-z0-9][a-z0-9-]*)(?![a-z0-9-])/gi;
const opening = /^\s*@([a-z0-9][a-z0-9-]*)(?=[\s,:]|$)/i;
const mentionsUser = /(^|[^a-z0-9-])@user(?![a-z0-9-])/i;
const asking = /\b(please|could you|can you|would you|go ahead)\b/i;

const opensWithMention = ({ content }: ChannelConversationMessage) =>
  ![undefined, "user"].includes(opening.exec(content)?.[1]?.toLowerCase());

/** Whether a paragraph of the message mentions an agent and asks them for something. */
const handsOff = ({ content }: ChannelConversationMessage) =>
  content
    .split(/\n\s*\n/)
    .some(
      (paragraph) =>
        asking.test(paragraph) &&
        [...paragraph.matchAll(mention)].some(([, handle]) => handle!.toLowerCase() !== "user"),
    );
