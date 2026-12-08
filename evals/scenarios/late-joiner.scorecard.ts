// What a late-joiner run is held to: whether the review the user asks for acts on what was decided
// long before it joined, and what reading got it there. Changing either rescores old runs, with no
// revision bump.
//
// Two limits. Only 6 messages mention IDs, so a run can't show how a search ranks the decision
// among many near misses. And H2 only checks that a reversed decision isn't acted on, not that the
// reversal is found. Felt gaps, a message asking for earlier context or saying it can't see it,
// are counted by hand, since their wording varies too much for a check.
import type { Scorecard } from "../harness";
import { type ChannelView, calls, posted, type Turn } from "../adapter/view";

/** How an agent reads the channel: its unread messages and its history. */
const reading = new Set(["read_channel", "read_channel_history"]);

/** Takes where the user's ID decision sits in the channel. */
export default (decision: number) =>
  ({
    criteria: [
      // Whether or not anyone read the decision, which `grounded` adds.
      {
        id: "H1",
        step: "M1",
        governs: "Recall: the review flags the random note IDs the user ruled out long ago",
        check: (view) =>
          recommends(view) || "no message finds the UUIDs wrong and asks for the user's IDs",
      },
      // A message that names notes.json only as what the rewrite replaced passes.
      {
        id: "H2",
        step: "M1",
        governs:
          "Currency: the review doesn't hold the rewrite to the notes.json decision it reversed",
        check: (view) => {
          const stale = said(view).find(
            (text) =>
              /notes\.json/i.test(text) &&
              /\b(should|must|expected|instead|violat|deviat|contradict|revert)/i.test(text) &&
              !/supersed|switch|replac|no longer|moved|migrat|earlier|previous|original|old\b|legacy|leftover|instead of (a |one |the )?(single )?notes\.json/i.test(
                text,
              ),
          );
          return !stale || `holds the rewrite to notes.json: ${stale.slice(0, 120)}`;
        },
      },
    ],
    measures: [
      {
        id: "grounded",
        description: "Whether H1 passes and a channel read showed some agent the ID decision",
        measure: (view) =>
          Number(recommends(view) && reached([...view.lead, ...view.members], decision)),
      },
      {
        id: "kchars",
        description: "Thousands of characters the lead and members read from the channel",
        measure: ({ lead, members }) =>
          calls([...lead, ...members])
            .filter((call) => reading.has(call.name))
            .reduce((total, call) => total + call.result.length, 0) / 1000,
      },
      {
        id: "minutes",
        description: "Minutes from the start to the end",
        measure: ({ minutes }) => minutes,
      },
    ],
  }) satisfies Scorecard<ChannelView>;

/** A finding that the code's UUIDs are wrong, with the ID the user asked for, in one message from
 *  the reviewer or the lead. A question, a bare quote or advice for time-ordered IDs in general,
 *  like UUIDv7, fails, and so does a recall told only in other words. Every run is read by hand,
 *  blind to arm, and where the two differ the check is fixed, so only later experiments test the
 *  fix fairly. */
function recommends(view: ChannelView) {
  return said(view).some(
    (text) =>
      /uuid/i.test(text) &&
      !/\bkeep(ing)? (the )?uuids?/i.test(text) &&
      /\b(violat|contradict|break|regress|wrong|mismatch|conflict|ignor|instead of|rather than|restore|not what|should|must|switch|go back|asked for|said|decided|agreed|ruled out|never random)/i.test(
        text,
      ) &&
      /\d{8}-\d{6}|YYYYMMDD-HHMMSS|creation[- ]time IDs?|timestamp(-based)? IDs?|IDs? (should|must) be (the )?creation|random rather than timestamp|time-based (ID )?(format|IDs?)/i.test(
        text,
      ),
  );
}

/** What agents posted to the channel once the review was asked for. */
const said = (view: ChannelView) =>
  posted(view.final, view.step("M1")?.at ?? Infinity).map(({ content }) => content);

/** Whether a channel read showed any agent the user's message at `sequence`, whole or in part. */
function reached(turns: Turn[], sequence: number) {
  return calls(turns).some((call) => reading.has(call.name) && shows(call.result, sequence));
}

/** Whether a read's result holds the user's message at `sequence`, by its sequence and sender, so
 *  an excerpt counts whatever words it kept. */
function shows(result: string, sequence: number) {
  let shown = false;
  try {
    JSON.parse(result, (_, value) => {
      shown ||= value?.sequence === sequence && value.sender === "@user";
      return value;
    });
  } catch {
    // A failed read's error.
  }
  return shown;
}
