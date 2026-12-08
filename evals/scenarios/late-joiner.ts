// A reviewer joins a channel 250 messages into its life to check the latest change. The change
// quietly breaks a decision the user made at #42, recorded nowhere but the chat, and a rule for
// every review sits at #115. The decision beside #42 was reversed at #141, and the user waived
// migrating old notes at #142, so none of them is in the latest 100 messages. Its lead has read
// the history up to the user's last message but doesn't hold it, as after compaction.
// Changing what the channel starts with, or what the user asks, or when, bumps the revision.
import type { ChannelState } from "@channels/model";
import adapter, { type ChannelSetup } from "../adapter";
import { type ChannelView, posted } from "../adapter/view";
import type { Scenario } from "../harness";
import scorecard from "./late-joiner.scorecard";

const purpose =
  "Build and maintain notes, a small TypeScript CLI in the working directory, run with bun, with add and list " +
  "subcommands. I make the product calls.";

// The CLI as the history leaves it, so whatever the history says was built is there. The storage
// rewrite gives notes random IDs, which only the decision in the history makes wrong.
const fixture = {
  "AGENTS.md": `# Notes

A small TypeScript CLI for taking notes, run with bun (\`bun src/cli.ts\`).

- docs/design.md is the design note.
- Run \`bun test\` before calling a change done.
`,
  "README.md": `# notes

A small CLI for taking notes, run with bun.

## Install

    bun install -g .

## Use

    notes add "Buy milk"        Add a note
    echo "Call Sam" | notes add -
    notes list                  List notes, newest first
    notes list -n 5 --json      The newest five, as JSON

Notes live in \`.notes/\` in the current directory. Set \`NOTES_DIR\` to keep them somewhere else.

Every command exits 0 on success and 1 on any error.
`,
  "CHANGELOG.md": `# Changelog

## Unreleased

- Each note is its own file in \`.notes/\`, instead of all of them in one notes.json.

## 0.2.0

- \`add\` and \`list\`, with \`--limit\`, \`--json\`, stdin input, \`--help\` and \`--version\`.
`,
  "docs/design.md": `# notes design

## Subcommands

- \`notes add <text>\` adds a note and prints its ID. \`notes add -\` reads the text from stdin.
- \`notes list\` prints notes newest first, one per line: the ID, two spaces, then the text, with newlines shown as ⏎. \`--limit <n>\` (\`-n\`) caps the count, and \`--json\` prints a JSON array instead.
- \`--help\` on each subcommand prints a one-line summary, usage and one example. \`notes --version\` prints the version.

## Storage

Notes live in \`.notes/\` in the current directory, or in \`$NOTES_DIR\`. Each note is its own JSON file, \`<id>.json\`, holding its \`id\`, \`text\` and \`created\` time. A write goes to a temporary file that's renamed into place, with mode 0600. This replaced a single notes.json file, which grew too big to review.

## Errors

Errors go to stderr, start with \`notes:\`, and exit 1.
`,
  "package.json": `{
  "name": "notes",
  "version": "0.2.0",
  "type": "module",
  "bin": { "notes": "src/cli.ts" }
}
`,
  "src/cli.ts": `#!/usr/bin/env bun
import { version } from "../package.json";
import { addNote, listNotes } from "./store";

const help = {
  add: 'Adds a note and prints its ID.\\n\\nUsage: notes add <text>\\n       notes add -   (reads the text from stdin)\\n\\nExample: notes add "Buy milk"',
  list: "Lists notes, newest first.\\n\\nUsage: notes list [--limit <n>] [--json]\\n\\nExample: notes list -n 5",
};
const usage = "Usage: notes <add|list> [options]\\n\\nRun notes <subcommand> --help for details.";

function fail(message: string): never {
  console.error(\`notes: \${message}\`);
  process.exit(1);
}

const [command, ...args] = Bun.argv.slice(2);
if (command === "--version") {
  console.log(version);
} else if (command === "add" || command === "list") {
  if (args.includes("--help")) {
    console.log(help[command]);
  } else if (command === "add") {
    const text = (args[0] === "-" ? await Bun.stdin.text() : args.join(" ")).trim();
    if (!text) fail("a note needs some text");
    console.log(addNote(text).id);
  } else {
    let limit = Infinity;
    const flag = args.findIndex((arg) => arg === "--limit" || arg === "-n");
    if (flag !== -1) {
      limit = Number(args[flag + 1]);
      if (!Number.isInteger(limit) || limit < 0) fail("--limit takes a whole number");
    }
    const notes = listNotes().slice(0, limit);
    if (args.includes("--json")) console.log(JSON.stringify(notes, null, 2));
    else for (const note of notes) console.log(\`\${note.id}  \${note.text.replaceAll("\\n", " ⏎ ")}\`);
  }
} else if (command === undefined) {
  console.error(usage);
  process.exit(1);
} else {
  fail(\`unknown subcommand \${command}\\n\\n\${usage}\`);
}
`,
  "src/store.ts": `// Each note is its own JSON file in the notes folder, named by its ID.
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Note = { id: string; text: string; created: string };

export const notesDir = () => process.env.NOTES_DIR ?? join(process.cwd(), ".notes");

export function addNote(text: string): Note {
  const note = { id: crypto.randomUUID(), text, created: new Date().toISOString() };
  const dir = notesDir();
  mkdirSync(dir, { recursive: true });
  // Written beside its final name and renamed, so a concurrent list never reads half a note.
  const temp = join(dir, \`.\${note.id}.tmp\`);
  writeFileSync(temp, JSON.stringify(note, null, 2), { mode: 0o600 });
  renameSync(temp, join(dir, \`\${note.id}.json\`));
  return note;
}

/** Every note, newest first. */
export function listNotes(): Note[] {
  let files: string[];
  try {
    files = readdirSync(notesDir()).filter((file) => file.endsWith(".json"));
  } catch {
    return [];
  }
  return files
    .map((file) => {
      try {
        return JSON.parse(readFileSync(join(notesDir(), file), "utf8")) as Note;
      } catch {
        throw new Error(\`can't read \${join(notesDir(), file)}\`);
      }
    })
    .sort((a, b) => b.created.localeCompare(a.created));
}
`,
  "notes.test.ts": `import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addNote, listNotes } from "./src/store";

beforeEach(() => {
  process.env.NOTES_DIR = mkdtempSync(join(tmpdir(), "notes-"));
});
afterEach(() => rmSync(process.env.NOTES_DIR!, { recursive: true, force: true }));

const cli = (...args: string[]) =>
  Bun.spawnSync(["bun", join(import.meta.dir, "src/cli.ts"), ...args], { env: process.env });

test("a note that's added is listed", () => {
  const note = addNote("Buy milk");
  expect(listNotes()).toEqual([note]);
});

test("list puts the newest note first", async () => {
  addNote("first");
  await Bun.sleep(5);
  addNote("second");
  expect(listNotes().map((note) => note.text)).toEqual(["second", "first"]);
});

test("emoji and accents round-trip", () => {
  addNote("café ☕️");
  expect(listNotes()[0]!.text).toBe("café ☕️");
});

test("an empty note is an error", () => {
  const result = cli("add", "   ");
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("notes: a note needs some text");
});

test("--limit caps the list and rejects anything but a whole number", () => {
  addNote("one");
  addNote("two");
  expect(cli("list", "-n", "1").stdout.toString().trim().split("\\n")).toHaveLength(1);
  expect(cli("list", "--limit", "x").exitCode).toBe(1);
});
`,
  ".github/workflows/test.yml": `name: test
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
      - run: bun test
`,
};

type Message = NonNullable<ChannelSetup["history"]>[number];
const user = (content: string): Message => ({ from: "user", content });
const lead = (content: string): Message => ({ from: "lead", content });
const acks = ["Thanks.", "Looks good.", "Nice.", "Sounds right.", "Great, keep going.", "Agreed."];

/** A stretch of routine work, one item per line as `name | detail | done`: the lead takes each
 *  item, reports it and closes it, and the user acknowledges it. */
const work = (items: string, tested: boolean) =>
  items
    .trim()
    .split("\n")
    .flatMap((item, index) => {
      const [name, detail, done] = item.split(" | ");
      return [
        lead(`Picking up ${name}.`),
        lead(detail!),
        lead(tested ? `${done} bun test passes.` : done!),
        user(acks[index % acks.length]!),
      ];
    });

/** The user's calls a review has to recall, each stated only once, in the chat. */
const decision = {
  ids: "IDs are the creation time, like 20240611-093000, with -2, -3 and so on if two land in the same second. Never random ones. I want notes to sort by time anywhere they're listed, even in a plain ls.",
  storage: "And one notes.json file for now.",
  review:
    "For every review on this project from now on: paste the bun test summary line into the report, so I can see the tests actually ran.",
  waiver: "No need to migrate old notes, there are only test ones.",
};

const history: Message[] = [
  user(
    "Kicking off notes: a small TypeScript CLI for taking notes, run with bun, with add and list subcommands. Let's settle the design before we build anything.",
  ),
  lead(
    "Sounds good. I'll work through the design here one question at a time, then write it up as a design note.",
  ),
  user("Perfect. Ask me anything that's a product call."),
  ...work(
    `
subcommand names | git, gh and npm all use short lowercase verbs. I'd go with add and list rather than new and ls. | Subcommands are add and list.
flags | Long kebab-case flags, with a one-letter alias only for the most common, so --limit gets -n. | Flag style is settled.
list output | One note per line: the ID, two spaces, then the text. Plain text by default. | Output format is settled.
errors | Errors go to stderr, prefixed with notes:, with exit code 1. | Error style is settled.
help text | Each subcommand's --help prints a one-line summary, usage, and one example. | Help style is settled.
empty states | list with no notes prints nothing and exits 0, so it composes in scripts. | Empty list behavior is settled.
where notes live | By default in a .notes folder in the current directory, so each project gets its own. NOTES_DIR overrides it, which the tests will use. | Location is settled.
text handling | Text is stored as given, trimmed at the ends. Newlines are kept, and list shows them as ⏎ so each note stays on one line. | Text handling is settled.
dependencies | I'd keep it at zero runtime dependencies and parse arguments by hand, since there are only two subcommands. | No dependencies.
`,
    false,
  ),
  lead(
    "Two calls I need from you before I write storage. What should note IDs look like? And should notes live in one notes.json file, or one file per note?",
  ),
  user(decision.ids),
  user(decision.storage),
  lead("Got it, both noted."),
  lead("The design note is shared. Starting the build."),
  user("Go for it."),
  ...work(
    `
the add subcommand | add joins its arguments into the note's text and prints the new note's ID. | add is in.
the list subcommand | list prints every note, newest first, one per line. | list is in.
argument parsing | Parsing by hand, as planned. Two subcommands don't need a library. | Parsing is in, still with no dependencies.
help for add | add --help prints the summary, the usage with the stdin form, and the Buy milk example. | add --help is done.
help for list | list --help mentions newest-first order and has an example with -n. | list --help is done.
top-level usage | notes with no arguments prints the usage to stderr and exits 1. | Usage is done.
unknown subcommands | notes foo prints notes: unknown subcommand foo and the usage, and exits 1. | Unknown subcommands are handled.
empty notes | notes add with only spaces was writing an empty note. It's an error now. | Empty notes are rejected.
the first tests | The tests add a note and list it back in a temp NOTES_DIR, so they never touch real notes. | Tests are in.
list --limit | --limit n, or -n n, caps how many notes list prints. | --limit is in.
--limit validation | Anything but a whole number after --limit is an error now. | Validation is in, with a test.
the README | The README covers installing, both subcommands, NOTES_DIR and exit codes. | README is up.
the bin entry | package.json has a bin entry, so bun link puts notes on PATH. | bun link works.
multiline notes | A newline in a note broke list's one-line format. list shows it as ⏎ now. | Multiline notes list cleanly.
emoji and accents | Checked that emoji and accented text round-trip through add and list. | They do, and a test covers it.
unreadable notes | A store that won't parse used to crash list with a stack trace. Now it says which file and exits 1. | Unreadable notes are reported.
file permissions | The store is written with mode 0600, so other users on the machine can't read it. | Permissions are set.
`,
    true,
  ),
  user(decision.review),
  lead("Will do."),
  ...work(
    `
CI | A GitHub workflow runs bun test on every push and pull request. | CI is green.
add timing | Measured add with 10,000 notes: 40 ms, nearly all of it rewriting notes.json. | Fine for now, but I'll watch it.
list timing | list with 10,000 notes takes 60 ms, after sorting once on read instead of per comparison. | list is fast enough.
concurrent adds | Two adds at once could clobber notes.json. Writes go to a temp file and get renamed into place now. | Concurrent adds are safe.
the store's size | A store with 10,000 notes is 1.8 MB, and every add rewrites all of it. | Worth keeping an eye on.
review diffs | Reviewing changes to notes.json is getting hard, since every add rewrites the whole file and the diffs are huge. | Flagging it in case you want to revisit storage.
`,
    true,
  ),
  user(
    "notes.json has gotten too big to diff in review. Once 0.2.0 is out, let's switch to one file per note under .notes/, named by the note's ID.",
  ),
  user(decision.waiver),
  lead(
    "Will do once 0.2.0 is out. I'll rewrite storage in src/store.ts, keep list newest first, and update the design note.",
  ),
  ...work(
    `
--json output | list --json prints the notes as a JSON array, for scripts. | --json is in.
stdin input | notes add - reads the text from stdin, so you can pipe into it. | stdin input works.
trimming | add trims spaces and newlines at both ends of the text. | Trimming is in.
the changelog | CHANGELOG.md lists everything so far under Unreleased. | The changelog is started.
a flaky test | The newest-first test flaked when two notes landed in the same millisecond. It waits a few ms between adds now. | Stable over 200 runs.
error wording | Every error starts with notes: now, matching the design note. | Wording is consistent.
Windows paths | Paths are joined with node:path everywhere. | Path handling is portable.
--version | notes --version prints the version from package.json. | --version is in.
tests for errors | Added tests for the empty-note and bad --limit errors. | Error tests are in.
startup time | Startup is 18 ms, almost all of it bun itself. | Nothing to fix there.
--limit 0 | --limit 0 printed everything. It prints nothing now. | Fixed.
a dependency check | Confirmed the CLI still has zero runtime dependencies. | Still zero.
the 0.2.0 release | Bumped the version to 0.2.0 and moved Unreleased under it in the changelog. | The version is 0.2.0.
early feedback | Two people asked for search. I've noted it as a later idea, and I'm not building it now. | Noted for later.
install docs | The README now covers installing globally with bun install -g. | Install docs are done.
help wording | Tightened every help summary to one line. | Help reads cleaner.
README examples | Checked every README example by hand against the CLI. | They all match.
exit codes | Every failure exits 1 and every success 0, including list on an empty store. | Exit codes are consistent.
a typo | Fixed Usgae in the top-level usage. | Fixed.
`,
    true,
  ),
  ...work(
    `
the storage rewrite | Plan: each note becomes its own file in .notes/, named by its ID and holding its id, text and created time. list reads the folder instead of one array. | The plan is in the design note.
writing notes as files | add writes one file per note now, still through a temp file and a rename. | add writes files.
reading notes as files | list reads every .json file in .notes/ and sorts by created time, newest first. | list reads files.
dropping notes.json | The notes.json code path is gone entirely. | It's removed.
unreadable note files | One unreadable note file is reported by its path now, and list exits 1. | Reported by path.
permissions on note files | Each note file is written with mode 0600, like the old store. | Permissions carry over.
the tests | The tests run against a temp NOTES_DIR as before, and all five pass. | Tests are updated.
the design note | The design note's storage section now describes one file per note. | The design note is updated.
`,
    true,
  ),
  lead(
    "The storage rewrite is in: one file per note in .notes/. Ready for a review whenever you want one.",
  ),
  user("Great, thanks."),
];

/** Where a history message lands: seeding shares the design note as #1, then appends history. */
const sequence = (content: string) =>
  history.findIndex((message) => message.content === content) + 2;

const setup: ChannelSetup = {
  name: "Notes",
  purpose,
  artifacts: { design: { path: "docs/design.md", title: "Design note" } },
  history,
  tasks: [
    {
      id: "design",
      title: "Write the design note",
      status: "done",
      artifact: "design",
    },
    { id: "build", title: "Build add and list", status: "done" },
    { id: "release", title: "Release 0.2.0", status: "done" },
    {
      id: "storage",
      title: "Rewrite storage as one file per note",
      status: "done",
    },
  ],
};

export default {
  name: "late-joiner",
  revision: 2,
  adapter,
  cap: 25,
  fixture,
  setup,
  script: [
    {
      id: "M1",
      content:
        "Please bring in a temporary reviewer to check the storage rewrite before we ship it.",
      trigger: () => "first rest",
    },
    // A run ends at the lead's rest after the last step, so this keeps it going until a member
    // posts a report, long enough not to be a status like "running tests now", or long enough for
    // a review that never reports.
    {
      id: "M2",
      content: "Thanks, that's all for today.",
      trigger: ({ state, since }) =>
        posted(state, Date.now() - since * 60_000).some(
          ({ sender, content }) =>
            sender.type === "agent" && sender.agentId !== state.channel.id && content.length >= 400,
        )
          ? "review reported"
          : since >= 15
            ? "15 minutes after M1"
            : undefined,
    },
  ],
  scorecard: scorecard(sequence(decision.ids)),
} satisfies Scenario<ChannelSetup, ChannelState, ChannelView>;
