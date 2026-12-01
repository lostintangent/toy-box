# Codex provider

This provider drives the installed `codex app-server` over bidirectional JSON-RPC with the owner's
existing CLI login. The published TypeScript exec SDK lacks the management and bidirectional
request surface it needs, so no OpenAI npm SDK or Toy Box login is involved. Codex allocates its own
thread IDs, which Sessions binds to the public IDs it reserved before creation.

## Native limits

Codex's public history omits questions, answers, and `update_plan` checklists, so they show live
but are absent when a session is rebuilt from history. Codex still keeps the underlying tool calls
in its model context. History also keeps at most 64 KiB of each command's output, its beginning and
end, so a reopened session shows that excerpt of a larger live result.

## Protocol upgrades

`protocol/index.ts` is upstream's Apache-2.0 protocol, generated against the CLI version its
header names. After a deliberate upgrade, run
`bun src/features/providers/server/codex/protocol/generate.ts`, then verify each changed method
against the installed CLI. The app-server includes experimental methods, so also check real CLI
create and resume, deferred tool discovery and invocation, questions, terminal results, subagents,
rename, and deletion alongside the protocol tests.
