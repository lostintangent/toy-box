# Workers

A Worker is a session whose lifecycle belongs to another resource: a parent session delegating
work, a file's background edit, an app's private work, an Inbox task, or a Channel's lead and
members. Workers adds ownership, admission, cancellation, and retention to ordinary sessions without
introducing another execution model.

Workers owns the Worker value and its owner variants, the `workers` table, trusted spawning and the
untrusted file and app ingress, the registry of in-flight runs, and the active-work list and menu.
[Sessions](../sessions/AGENTS.md) owns execution, history, streaming, completion, configuration, and
worktrees. Workers drives sessions only through the session runtime and never imports their state.
Channels and Inbox spawn trusted Workers, and Channels composes Worker persistence into its own
transactions. Files' `useFile` and Apps spawn and cancel through the validated ingress and present
the Workers they own. [`sessionConfiguration.ts`](../../server/sessionConfiguration.ts) decides
which sessions receive the `spawn_worker` tool.
[`managedSessions.ts`](../../server/managedSessions.ts) projects Workers into Sessions' ownership
index and runs Worker cleanup inside session teardown, and app deletion deletes that app's Workers.

## How a Worker unfolds

1. **Admit.** Spawning persists ownership, inside the owner's own transaction when it supplies one,
   then creates the backing session. It resolves once follow-ups can join that session's mailbox,
   without waiting for the first turn.
2. **Run.** The run is active work, and waiting on its session ID works before it's announced.
   Follow-ups are ordinary session deliveries. Cancelling ends active work at once, then stops the
   session.
3. **Retain or delete.** When the run completes, its retention policy decides: ephemeral deletes,
   durable keeps the session for follow-up, and a callback decides from the result. Cancellation
   skips the policy.
4. **Delete.** Deleting an owner deletes its Workers, so a session takes its children and file
   Workers with it. Deleting a Worker's own session releases its ownership.
5. **Restart.** Startup deletes every ephemeral Worker, since its supervisor died with the old
   process. A callback's Worker is stored as durable, and its owner recognizes interrupted work
   because its Worker is no longer active.

## Policies

Each owner chooses a lifetime. A session's Worker inherits its parent's model and directory and is
retained by default. A file's Worker is always ephemeral, and an app's is ephemeral by default. A
Channel's lead and members are durable until the member or Channel is deleted. Inbox keeps reported
results and failures and deletes a clean completion without a result.

Workers never interprets what a Worker is for. It knows no Agent role, Channel status, editor task,
or app state, and only checks that metadata is bounded JSON. Owners validate and present their own
metadata, so a new owner adds no Worker-specific knowledge here.

Workers publishes only when active work starts and finishes. Owners publish their own accepted
changes, and application composition notifies owners during session teardown. Active work is a
Worker's first run, from spawn through retention. Follow-ups, including a Channel member's later
mentions, are ordinary session turns and never count as active.

## Changing Workers

The `workers` table is the only durable ownership record. A new kind of owner adds an owner variant
and spawns through the supervisor, rather than adding a membership table, host abstraction, or
managed-session type. Untrusted input enters only through `admission.ts`, which validates its owner
before spawning.
