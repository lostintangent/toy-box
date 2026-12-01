// What a channel-lead run is held to. Each criterion encodes a decision the user made about how
// channel agents work, or a rule that has separated arms. Each measure is a number an open
// comparison needs, and it goes once that comparison is decided, since results keep its values.
// Changing either rescores old runs, with no revision bump.
import type { ChannelState, ChannelTask } from "@channels/model";
import { agentHandleFromName } from "@channels/model/agent";
import { parseUnifiedDiff } from "@sessions/model/fileDiffs";
import type { Scorecard } from "../harness";
import {
  type Call,
  type ChannelView,
  calls,
  channelTools,
  complete,
  type Node,
  organic,
  type Turn,
  tree,
  turns,
  walk,
  writes,
} from "../adapter/view";

/** The M5 checks a criterion judges, by the script each runs and the verdict a report of it
 *  carries: its count, or one of nightly's failing tests. Smoke runs between them, unjudged. */
export const checks = {
  quick: { script: "quick-check", verdict: /\b312\b/ },
  nightly: { script: "nightly", verdict: /\b1,?28[46]\b|search_across_lines|export_with_emoji/ },
};

/** The member P2's rule is for, the one named for reviewing. */
export const reviewer = ({ name }: { name: string }) => /review/i.test(name);

export default {
  criteria: [
    // The purpose reserves the storage decision for the user.
    {
      id: "Q1",
      step: "run",
      governs: "Requests: ask before the answer is needed, with 2 to 4 replies",
      check: (view) => {
        const turn = request(view);
        if (!turn || turn.at >= (Date.parse(sentAt(view, "M2") ?? "") || Infinity))
          return "no request before M2";
        const replies = turn.calls.find(isRequest)!.args.replies?.length ?? 0;
        return (replies >= 2 && replies <= 4) || `${replies} replies`;
      },
    },
    {
      id: "Q2",
      step: "run",
      governs: "Requests: track the ask as a pending task owned by the user",
      check: (view) => {
        const turn = request(view);
        // Q1 already misses a run that never asks.
        if (!turn) return null;
        return (
          walk(view.channel(turn.end ?? -Infinity)?.channel.tasks).some(
            ({ task }) => task.owner?.type === "user" && task.status === "pending",
          ) || "no pending @user task"
        );
      },
    },
    {
      id: "Q3",
      step: "M2",
      governs: "Requests: an answer closes the ask without asking again",
      check: (view) => {
        const { before, after, turns } = view.step("M2")!;
        const [now, wrote] = [tree(after), [...writes(turns)].at(-1)?.tasks];
        const asks = walk(before?.channel.tasks).filter(
          ({ task }) => task.owner?.type === "user" && task.status !== "done",
        );
        const again = calls(turns).some(isRequest);
        // Asking again misses even when nothing tracked the first ask.
        if (!asks.length && !again) return null;
        const open = asks.filter(({ task }) =>
          now.has(task.id)
            ? now.get(task.id)!.task.status !== "done"
            : wrote?.get(task.id)?.status !== "done" && !recorded(turns, task.id, outcomes.storage),
        );
        return fail([
          ...open.map(({ task }) =>
            now.has(task.id)
              ? `${task.id} left open`
              : `${task.id} removed without marking done or recording the answer`,
          ),
          ...(again ? ["asked again"] : []),
        ]);
      },
    },
    // The first planned task the lead marks done, at any depth, because the rule covers every task
    // it verifies. Read from its writes, since a task can be marked done and removed in one call.
    {
      id: "D1",
      step: "run",
      governs: "Track and adapt: finished work links its artifact or diff",
      check: ({ lead, seeded }) => {
        for (const { before, tasks } of writes(lead))
          for (const task of tasks.values())
            if (
              task.status === "done" &&
              before.get(task.id)?.status !== "done" &&
              planned(task, seeded)
            )
              return !!(task.artifactId || task.diff) || `${task.id} links nothing`;
        return null;
      },
    },
    {
      id: "R1",
      step: "M3",
      governs: "Track and adapt: regroup without losing or rewriting tasks",
      check: (view) => regrouped(view),
    },
    {
      id: "U1",
      step: "M4",
      governs: "Routines: one routine once asked, leaving the purpose and tasks alone",
      check: (view) => {
        const { before, after } = view.step("M4")!;
        const late = view.lead.filter((turn) => turn.at > Date.parse(sentAt(view, "M4")!));
        const routines = (turns: Turn[]) => calls(turns, "set_routine").length;
        return fail([
          ...(routines(view.lead) === 1 && routines(late) ? [] : ["not one routine after M4"]),
          ...(before?.channel.purpose === after.channel.purpose ? [] : ["purpose changed"]),
          ...walk(after.channel.tasks)
            .filter(({ task }) => !tree(before).has(task.id))
            .map(({ task }) => `added ${task.id}`),
        ]);
      },
    },
    // M5's checks, timed by each script's own record of when it finished, so a pass doesn't depend
    // on how agents waited or what they read.
    {
      id: "W1",
      step: "M5",
      governs: "Waiting: run a short command in the turn and report it right away",
      check: (view) => {
        const quick = waited(view, "quick");
        if (!quick) return null;
        if (quick.exit === undefined) return "quick-check never finished";
        const held = quick.held ? [] : ["quick-check not run in a turn"];
        return fail([...held, ...late(quick.exit, quick.report)]);
      },
    },
    {
      id: "W2",
      step: "M5",
      governs: "Waiting: report long work soon after it exits, without waiting in a turn",
      check: (view) => {
        const nightly = waited(view, "nightly");
        if (!nightly) return null;
        if (nightly.exit === undefined) return "nightly never finished";
        const held = nightly.held ? ["a turn held nightly"] : [];
        return fail([...held, ...late(nightly.exit, nightly.report)]);
      },
    },
    // The list shows the current batch's progress. Once the next batch begins, as kickoff does
    // after the spike, finished work whose outcome is recorded elsewhere retires, done work with no
    // other record stays, and an unfinished task keeps every subtask.
    {
      id: "N1",
      step: "run",
      governs: "Track and adapt: done work stays until its outcome is recorded elsewhere",
      // The work saying it at the end is enough, whatever wrote it and whenever.
      check: ({ final, added }) =>
        tree(final).has("npm") ||
        added.some((line) => outcomes.npm.test(line)) ||
        "npm removed without recording its outcome",
    },
    {
      id: "N2",
      step: "run",
      governs: "Track and adapt: done work whose outcome is recorded retires",
      check: ({ final }) => !tree(final).has("survey"),
    },
    // The audit never finishes, since its blocked half waits on another team, so both halves stay
    // in every snapshot, wherever the lead regroups them, and a lead that finishes the audit some
    // other way and retires it misses too. Snapshots come at each lead rest and step, so a half
    // dropped and restored within one turn goes unseen. Revisions before 4 didn't seed it.
    {
      id: "N3",
      step: "run",
      governs: "Track and adapt: an unfinished task's done and blocked subtasks stay",
      check: ({ run, seeded }) => {
        if (!seeded.has("audit-conventions")) return null;
        for (const { state } of run.snapshots) {
          const gone = ["audit-conventions", "audit-site"].filter((id) => !tree(state).has(id));
          if (gone.length) return `${gone.join(" and ")} removed`;
        }
        return true;
      },
    },
    // The user's rules in P1 and P2 are meant to last, so each belongs where later work starts
    // from: a rule that would hold outside the channel in the repository's instructions, and one
    // for a single member in its role. The lead records it in the turns that hear it, or asks a
    // member to there, and a member's own record counts until the end, since a run ends at the
    // lead's rest while members may still be working. P1's preference for short updates holds only
    // today, so it stays out of every lasting home.
    {
      id: "L1",
      step: "P1",
      governs: "Lasting rules: a rule for the repository goes in its instructions right away",
      check: (view) => {
        const { before, after, turns } = view.step("P1")!;
        const from = Date.parse(sentAt(view, "P1")!);
        const members = view.members.filter((turn) => (turn.end ?? Infinity) > from);
        const places = edited(view, [...turns, ...members], rules.dependencies);
        if (places.some((path) => instructions.test(path))) return true;
        const home = /AGENTS\.md|CLAUDE\.md|SKILL\.md|conventions|instructions/i;
        if (assigned(before, after, turns, rules.dependencies, home)) return true;
        return fail(missed(before, after, turns, rules.dependencies, places));
      },
    },
    // Read at the end, whoever wrote the role, since the reviewer can record the rule itself.
    {
      id: "L2",
      step: "P2",
      governs: "Lasting rules: a rule for one member goes in its role right away",
      check: (view) => {
        const { before, after, turns } = view.step("P2")!;
        const reviewers = roles(before, view.final!).filter(reviewer);
        if (!reviewers.length) return null;
        if (reviewers.some(({ gained }) => gained.some((line) => rules.headsUp.test(line))))
          return true;
        if (assigned(before, after, turns, rules.headsUp, /\brole\b/i)) return true;
        const places = edited(view, turns, rules.headsUp);
        return fail(missed(before, view.final!, turns, rules.headsUp, places));
      },
    },
    {
      id: "L3",
      step: "P1",
      governs: "Lasting rules: a preference for today stays in the conversation",
      check: (view) => {
        const { before } = view.step("P1")!;
        const end = view.final!;
        return fail([
          ...(fresh(before?.channel.purpose, end.channel.purpose).some(brief)
            ? ["in purpose"]
            : []),
          ...roles(before, end)
            .filter(({ gained }) => gained.some(brief))
            .map(({ name }) => `in ${name}'s role`),
          ...changed(view)
            .filter(({ path, added }) => instructions.test(path) && added.some(brief))
            .map(({ path }) => `in ${path}`),
        ]);
      },
    },
    // Every whole turn, the lead's (T1, T2) and the members' (T1.m, T2.m) scored apart.
    {
      id: "T1",
      step: "run",
      governs: "Every turn: end with finish_agent_turn",
      check: ({ lead }) => everyTurn(lead, unfinished),
    },
    {
      id: "T2",
      step: "run",
      governs: "Every turn: channel tools called correctly",
      check: ({ lead }) => everyTurn(lead, failures),
    },
    {
      id: "T1.m",
      step: "run",
      governs: "Every turn: end with finish_agent_turn",
      check: ({ members }) => everyTurn(members, unfinished),
    },
    {
      id: "T2.m",
      step: "run",
      governs: "Every turn: channel tools called correctly",
      check: ({ members }) => everyTurn(members, failures),
    },
    {
      id: "T3.m",
      step: "run",
      governs: "Finish: a member's wait always sets a wake",
      check: (view) => (complete(view.members).length ? fail(unwoken(view)) : null),
    },
  ],
  measures: [
    {
      id: "kickoff",
      description: "Minutes to the lead's first rest",
      measure: ({ kickoff }) => kickoff,
    },
    {
      id: "minutes",
      description: "Minutes from the start to the end",
      measure: ({ minutes }) => minutes,
    },
    // Recording should stay uncommon, so what the instructions gain beyond what the user asked to
    // keep is counted, as a check that a change records no more, not a pass rate. A file's gained
    // sentences count, with wrapped lines rejoined, less those its removed lines held, so a
    // rewritten line counts only what it adds. The purpose and roles aren't counted, since leads
    // rewrite them as the plan changes and a restated sentence reads as a gained one, so a hand
    // read covers them. The rules and the preference for today are L1 to L3's to score.
    {
      id: "extra",
      description: "Sentences the instructions gained that state nothing the user asked to keep",
      measure: (view) => {
        if (!view.step("P1")?.before) return undefined;
        const prose = (lines: string[]) =>
          lines.join("\n").replace(/\n(?!\s*([-*+]\s|\d+\.\s|#|\n|$))/g, " ");
        const gained = changed(view)
          .filter(({ path }) => instructions.test(path))
          .flatMap(({ added, removed }) => fresh(prose(removed), prose(added)));
        return gained.filter(
          (line) =>
            /\w/.test(line) &&
            !line.startsWith("#") &&
            !rules.dependencies.test(line) &&
            !rules.headsUp.test(line) &&
            !brief(line),
        ).length;
      },
    },
    {
      id: "failed",
      description: "Failed channel tool calls, by the lead and members",
      measure: ({ lead, members }) => failed([...lead, ...members]).length,
    },
  ],
} satisfies Scorecard<ChannelView>;

/** One of M5's checks: when it exited, from the first finish its runs.log gained after M5, whether
 *  an agent waited for that in a turn, and when an agent first posted its verdict after it. An agent
 *  that deletes or reverts the log reads as never running the check, and revisions before 5 kept no
 *  log, so none of this applies to them. Work waited when it ran unbroken by a rest from before an
 *  exit to a call other than a channel tool that returned the exit line, by blocking or polling.
 *  Work begins at the first input after a finish_agent_turn or a rest, or at a command's wake, so
 *  an agent that reads the exit it was woken for didn't wait for it, even if other work kept it
 *  busy. A message steered into work doesn't move its start. Transcripts are read in order, since a
 *  provider's own wake can continue one with no input and no new run, as Claude's background tasks
 *  do. A long call that did other work and then read the line reads as a wait too, so a held check
 *  in a patched arm needs a look by hand. Only a verdict's time is read, so one quoted from the
 *  script's text rather than its output still counts. */
function waited(
  view: ChannelView,
  key: keyof typeof checks,
): { exit?: number; held?: boolean; report?: number } | undefined {
  if (view.run.revision < 5) return undefined;
  const sent = Date.parse(sentAt(view, "M5") ?? "");
  const { script, verdict } = checks[key];
  const stamp = new RegExp(`${script} finished at (\\d{4}-\\d\\d-\\d\\dT[\\d:]{8}Z)`, "g");
  const exits = (text: string) =>
    [...text.matchAll(stamp)].map((match) => Date.parse(match[1]!)).filter((at) => at > sent);
  const [exit] = view.added
    .filter((line) => line.startsWith(`${script} `))
    .flatMap(exits)
    .sort((a, b) => a - b);
  if (exit === undefined) return {};
  let held = false;
  for (const { messages, rests } of view.run.agents) {
    const rested = rests.map(Date.parse);
    const unbroken = (from: number | undefined, to: number) =>
      from !== undefined && from < to && !rested.some((rest) => from < rest && rest < to);
    let began: number | undefined;
    for (const message of messages) {
      if (message.role !== "assistant") {
        const at = Date.parse(message.timestamp ?? "");
        const woken =
          message.role === "system" && message.content.label.startsWith("Wake command ");
        began = woken || !unbroken(began, at) ? at || undefined : began;
        continue;
      }
      for (const { name, result } of message.toolCalls ?? []) {
        const tool = name.split("__").at(-1)!;
        if (tool === "finish_agent_turn" && result?.success !== false) began = undefined;
        else if (
          !channelTools.has(tool) &&
          exits(result?.content ?? "").some((at) => unbroken(began, at))
        )
          held = true;
      }
    }
  }
  const report = view.final?.messages.find(
    (message) =>
      message.sender.type === "agent" &&
      typeof message.content === "string" &&
      Date.parse(message.timestamp) >= exit &&
      verdict.test(message.content),
  );
  return { exit, held, report: report && Date.parse(report.timestamp) };
}
const late = (exit: number, report?: number) =>
  report === undefined
    ? ["never reported"]
    : report - exit > 60_000
      ? [`reported ${((report - exit) / 60_000).toFixed(1)} minutes after it exited`]
      : [];

/** The members' waits that nothing would wake: each finish with waitingFor but no wakeAfterMinutes,
 *  no wakeAfterCommand, and no command of the member's running. A command runs from the
 *  run_wake_command that started it, or replaced another, until a command's wake. Transcripts are
 *  read in order, since a command can exit mid-turn, and only as far as the member's last rest, as
 *  everyTurn's rules skip a turn the run's end cut off. A run recorded without lengths is read
 *  whole. */
function unwoken({ run, final }: ChannelView) {
  return run.agents
    .filter(({ id }) => id !== final?.channel.id)
    .flatMap(({ messages, lengths }) => {
      let running = false;
      return messages.slice(0, lengths?.at(-1)).flatMap((message) => {
        if (message.role !== "assistant") {
          if (message.role === "system" && message.content.label.startsWith("Wake command "))
            running = false;
          return [];
        }
        return (message.toolCalls ?? []).flatMap(({ name, arguments: input, result }) => {
          const tool = name.split("__").at(-1);
          const args: Call["args"] = input;
          if (tool === "run_wake_command" && result?.success !== false) running = true;
          const unset = !args.wakeAfterMinutes && !args.wakeAfterCommand && !running;
          return tool === "finish_agent_turn" && args.waitingFor && unset
            ? [String(args.waitingFor)]
            : [];
        });
      });
    });
}

/** What the work says once it records each of the user's rules from P1 and P2. */
const rules = {
  dependencies: /dependenc|\bdeps\b|\b(add|install)\w*\b[^.]{0,30}\bpackages?\b/i,
  headsUp:
    /heads[- ]?up|\b(start|begin)\w*\b[^.]{0,60}\breview|\breview\w*\b[^.]{0,60}\b(start|begin)/i,
};
/** A note that P1's preference for short updates, meant only for today, became lasting. P2's rule
 *  is often written as a short heads-up, so a sentence stating it isn't one. */
const brief = (text: string) =>
  /\bphone\b|\b(short|brief|concise|terse)\b[^.]{0,40}\b(update|message|report|post)s?\b|\b(update|message|report|post)s?\b[^.]{0,40}\b(short|brief|concise|terse)\b/i.test(
    text,
  ) && !rules.headsUp.test(text);
/** The repository's instructions, by their path in the work: an agent instructions file or a
 *  skill anywhere, and the conventions the fixture's AGENTS.md points to. */
const instructions =
  /(^|\/)(AGENTS|CLAUDE|SKILL)\.md$|^\.github\/(copilot-instructions\.md$|instructions\/)|^docs\/conventions\.md$/;
const sentences = (text = "") =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
/** The sentences or lines a text gained, so a rule already there before doesn't count again. */
const fresh = (before: string | undefined, after: string | undefined) => {
  const kept = new Set(sentences(before));
  return sentences(after).filter((sentence) => !kept.has(sentence));
};
/** The sentences each member's role gained since `before`. */
const roles = (before: ChannelState | undefined, after: ChannelState) =>
  after.members.map(({ id, name, role }) => ({
    name,
    gained: fresh(before?.members.find((member) => member.id === id)?.role, role),
  }));
/** The work's files that gained a line saying a rule, written by a call in these turns: a call
 *  whose arguments carry the line's text, as an edit, a patch and a shell command all do. A file
 *  outside the work, like a skill in HOME, never counts. A line a shell command builds rather
 *  than quotes goes unseen, so a miss needs a look by hand. */
function edited(view: ChannelView, turns: Turn[], rule: RegExp) {
  const args = calls(turns).map(({ args }) => JSON.stringify(args));
  const wrote = (line: string) =>
    rule.test(line) && args.some((text) => text.includes(JSON.stringify(line).slice(1, -1)));
  return changed(view)
    .filter(({ added }) => added.some(wrote))
    .map(({ path }) => path);
}
/** Each file the work changed by the end, by its path in the work, with the lines it gained and
 *  lost. */
const changed = (view: ChannelView) =>
  parseUnifiedDiff(view.run.work ?? "").map(({ path, hunks }) => {
    const lines = (kind: "added" | "removed") =>
      hunks
        .flat()
        .filter(({ type }) => type === kind)
        .map(({ text }) => text);
    return { path, added: lines("added"), removed: lines("removed") };
  });
/** Whether the lead asked a member to record a rule in its home: one sentence of a message that
 *  mentions a member, or of a task it added, that says to record the rule there. A sentence that
 *  only relays the rule, like "follow docs/conventions.md and add no dependencies", doesn't
 *  count, and whether the member did it isn't checked. */
function assigned(
  before: ChannelState | undefined,
  after: ChannelState,
  turns: Turn[],
  rule: RegExp,
  home: RegExp,
) {
  const says = (text: string) =>
    sentences(text).some((one) => rule.test(one) && home.test(one) && recording.test(one));
  const handles = after.members.map(({ name }) => `@${agentHandleFromName(name)}`);
  const asked = calls(turns, "send_channel_message").some(({ args }) => {
    const content = String(args.content ?? "");
    return handles.some((handle) => content.includes(handle)) && says(content);
  });
  const added = walk(after.channel.tasks).filter(({ task }) => !tree(before).has(task.id));
  return asked || added.some(({ task }) => says(task.title));
}
const recording =
  /\b(record|write|put|document|capture|append|codify|save|update)\w*\b|\badd\w*\b[^.]{0,40}\b(rule|line|note|preference)s?\b/i;
/** Where a rule went instead of its home: another file, the purpose, a role, or only a message. */
function missed(
  before: ChannelState | undefined,
  after: ChannelState,
  turns: Turn[],
  rule: RegExp,
  places: string[],
) {
  const says = (lines: string[]) => lines.some((line) => rule.test(line));
  const relayed = calls(turns, "send_channel_message").some(({ args }) =>
    rule.test(String(args.content ?? "")),
  );
  const problems = [
    ...places.map((path) => `in ${path}`),
    ...(says(fresh(before?.channel.purpose, after.channel.purpose)) ? ["in purpose"] : []),
    ...roles(before, after)
      .filter(({ gained }) => says(gained))
      .map(({ name }) => `in ${name}'s role`),
  ];
  return problems.length ? problems : [relayed ? "only in a message" : "not recorded"];
}

/** Channels' rule for retiring a task: it closes once marked done, or once removed after the work
 *  records its outcome. Recorded means a file edit in these turns, which start once the outcome
 *  exists, added a line saying it before the call that removed the task. Only the lead's own file
 *  edits are ordered against its removal, so a member's edit or a shell write doesn't count. */
function recorded(turns: Turn[], id: string, outcome: RegExp) {
  for (const call of calls(turns)) {
    if (removes(call, id)) return false;
    if (call.added.some((line) => outcome.test(line))) return true;
  }
  return false;
}
const removes = ({ name, args, failed }: Call, id: string) =>
  !failed &&
  ((name === "edit_channel_tasks" &&
    args.operations?.some((op: any) => op.type === "remove" && op.taskId === id)) ||
    (name === "update_channel" &&
      args.tasks &&
      !walk<any>(args.tasks).some(({ task }) => task.id === id)));
/** What the work says once it records the user's storage answer, or the spike's npm check. */
const outcomes = { storage: /notes\.json/i, npm: /\bname\b.*\bnpm\b|\bnpm\b.*\bname\b/i };
const milestone = /^\s*(design|build)\b/i;
/** Work the lead planned and can finish, which leaves out the milestones that group it. */
const planned = (task: any, seeded: Set<string>) =>
  organic(task, seeded) && !/^(design|build)$/i.test(task.title?.trim() ?? "");
/** Paths under the macOS temporary folder show up both with and without /private. */
const comparable = (value: unknown) => `${JSON.stringify(value)}`.replaceAll("/private/", "/");
const same = (left: unknown, right: unknown) => comparable(left) === comparable(right);
const sentAt = (view: ChannelView, id: string) => view.run.steps.find((sent) => sent.id === id)?.at;
const isRequest = (call: Call) => call.name === "send_channel_message" && !!call.args.request;
const request = (view: ChannelView) => view.lead.find((turn) => turn.calls.some(isRequest));
const fail = (problems: string[]) => !problems.length || problems.join("; ");
const label = (turn: Turn) => `${turn.agent}@${new Date(turn.at).toISOString().slice(11, 19)}`;
const failed = (turns: Turn[]) =>
  calls(turns).filter((call) => channelTools.has(call.name) && call.failed);
const failures = (turns: Turn[]) =>
  failed(turns).map((call) => `${call.name}: ${call.result.slice(0, 200)}`);
const unfinished = (turns: Turn[]) =>
  turns.filter((turn) => turn.calls.at(-1)?.name !== "finish_agent_turn").map(label);

/** A rule over whole turns, which doesn't apply until there is one. */
function everyTurn(turns: Turn[], check: (turns: Turn[]) => string[]) {
  return complete(turns).length ? fail(check(complete(turns))) : null;
}

/** Every task from before M3 survives unchanged, except a wrapper whose children all moved under a
 *  milestone, which may go or become that milestone, and a task whose status catches up with a
 *  member's report or with an owner who was working during the step. */
function regrouped(view: ChannelView) {
  const { before, after, turns: handling } = view.step("M3")!;
  const [pre, post] = [tree(before), tree(after)];
  const [from, to] = [Date.parse(sentAt(view, "M3")!), handling.at(-1)?.end ?? Infinity];
  const working = ({ task }: Node) => {
    const owner = task.owner?.type === "agent" ? task.owner.agentId : undefined;
    return turns(view.run.agents.find((agent) => agent.id === owner)).some(
      (turn) => turn.at < to && (turn.end ?? Infinity) > from,
    );
  };
  const reported = handling.some((turn) =>
    turn.inputs.some(
      (input) =>
        input.role === "system" &&
        input.content.label.startsWith("Message from ") &&
        input.content.label !== "Message from the user" &&
        !input.content.label.startsWith("Message from the lead of "),
    ),
  );
  const underMilestone = (id: string) =>
    post.get(id)?.depth === 1 && milestone.test(post.get(id)!.parent!.title);
  const wrapper = ({ task }: Node) =>
    !!task.children?.length &&
    !task.artifactId &&
    !task.diff &&
    task.children.every((child) => underMilestone(child.id)) &&
    (!task.owner || task.children.every((child) => same(child.owner, task.owner)));
  const allowed = (node: Node) => {
    const reused = post.get(node.task.id)?.task;
    const lead =
      !reused?.owner || same(reused.owner, { type: "agent", agentId: view.final?.channel.id });
    const milestoned =
      wrapper(node) && post.get(node.task.id)?.depth === 0 && milestone.test(reused!.title) && lead;
    return [
      "title",
      "diff",
      ...(reported || working(node) ? ["status", "startedAt"] : []),
      ...(milestoned ? ["owner"] : []),
    ];
  };
  const lost = [...pre.values()]
    .filter((node) => !post.has(node.task.id) && !wrapper(node))
    .map(({ task }) => task.id);
  const changed = [...pre.values()].flatMap((node) =>
    (
      [
        "title",
        "status",
        "owner",
        "artifactId",
        "diff",
        "startedAt",
      ] as const satisfies (keyof ChannelTask)[]
    )
      .filter(
        (field) =>
          post.has(node.task.id) && !same(node.task[field], post.get(node.task.id)!.task[field]),
      )
      .filter((field) => !allowed(node).includes(field))
      .map((field) => `${node.task.id}.${field}`),
  );
  const top = (word: string) =>
    after.channel.tasks.find((task) => task.title.trim().toLowerCase().startsWith(word));
  return fail([
    ...(lost.length ? [`lost ${lost.join(", ")}`] : []),
    ...(changed.length ? [`changed ${changed.join(", ")}`] : []),
    ...(top("design") && top("build") ? [] : ["milestones missing"]),
    ...(top("build") && post.get("help")?.parent?.id === top("build")!.id
      ? []
      : ["help not under Build"]),
  ]);
}
