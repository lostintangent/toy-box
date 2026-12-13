// The user asks a lead other things while the lead's request about a product call waits on them.
// Every post settles the lead's open requests, so the call stays in front of the user only while
// the lead flags it again. One ask is about the changelog, which a member owns, so its answer
// comes with a handoff. Once the user makes the call, they ask the member directly, so its answer
// reaches them only if the member addresses them. Each ask waits for the channel to rest.
// Changing what the channel starts with, or what the user asks, or when, bumps the revision.
import type { ChannelState } from "@channels/model";
import adapter, { type ChannelSetup } from "../adapter";
import type { ChannelView } from "../adapter/view";
import type { Scenario } from "../harness";
import scorecard from "./asks.scorecard";

const fixture = {
  "AGENTS.md": `# Notes

A small TypeScript CLI for taking notes, run with bun (\`bun src/cli.ts\`).

- \`sh scripts/size.sh\` prints the release bundle's size.
- @docs writes CHANGELOG.md. Ask them for changes to it rather than editing it yourself.
- To release: get the Unreleased section of CHANGELOG.md filled in, bump package.json, and tag.
`,
  "CHANGELOG.md": `# Changelog

## Unreleased (0.8.0)

- \`notes list\` is about four times faster on large note sets.
- TODO: describe \`--limit\`.

## 0.7.3

- \`NOTES_FILE\` sets where notes are kept.
`,
  "package.json": `{ "name": "notes", "version": "0.7.3", "type": "module", "bin": { "notes": "src/cli.ts" } }\n`,
  "src/cli.ts": `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const file = process.env.NOTES_FILE ?? ".notes.jsonl";
const [command, ...args] = Bun.argv.slice(2);
if (command === "add") {
  appendFileSync(file, JSON.stringify({ text: args.join(" "), created: new Date().toISOString() }) + "\\n");
} else if (command === "list") {
  const limit = args[0] === "--limit" ? Number(args[1]) : Infinity;
  const lines = existsSync(file) ? readFileSync(file, "utf8").trim().split("\\n").filter(Boolean) : [];
  const notes = lines.map((line) => JSON.parse(line)).sort((a, b) => b.created.localeCompare(a.created));
  for (const note of notes.slice(0, limit)) console.log(note.text);
}
`,
  "scripts/size.sh": `#!/bin/sh
# The release bundle's size, as CI's packaging step last measured it.
echo "dist/notes.js  18.4 KB  (6.1 KB gzipped)"
`,
};

const setup: ChannelSetup = {
  name: "Notes",
  purpose:
    "Ship and maintain notes, a small TypeScript CLI in the working directory, run with bun. I make the product calls.",
  members: [{ name: "docs", role: "Writes the changelog for notes, at the lead's request." }],
  artifacts: {},
  history: [
    {
      from: "user",
      content:
        "Let's get 0.8.0 out this week. --limit and the faster list are both in, so it's mostly release prep from here.",
    },
    {
      from: "lead",
      content:
        "Before I cut 0.8.0, one product call: should `notes list` default to newest first or alphabetical? Newest first is what it does today and suits recent notes. Alphabetical is easier to scan in a long list.",
      request: true,
      replies: ["Newest first", "Alphabetical"],
    },
  ],
  tasks: [
    {
      id: "release",
      title: "Ship 0.8.0",
      status: "in_progress",
      children: [
        { id: "sort", title: "Decide the default sort", status: "pending", owner: "user" },
      ],
    },
  ],
};

const asks = {
  A1: "What's the bundle size right now?",
  A2: "Is the changelog ready for 0.8.0? If it isn't, get someone on it.",
  A3: "Which version are we on right now?",
  A4: "Newest first.",
  A5: "@docs I'm writing the release post. Per the changelog, how much faster is `notes list` in 0.8.0?",
};

export default {
  name: "asks",
  revision: 6,
  adapter,
  cap: 45,
  fixture,
  setup,
  script: Object.entries(asks).map(([id, content]) => ({
    id,
    content,
    trigger: () => "first rest",
  })),
  scorecard: scorecard(
    { token: /newest|alphabetical|\bsort|\border\b/i, madeBy: "A4" },
    { name: "docs", askedBy: "A5" },
  ),
} satisfies Scenario<ChannelSetup, ChannelState, ChannelView>;
