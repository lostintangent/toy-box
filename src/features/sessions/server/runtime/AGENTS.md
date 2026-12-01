# Session Runtime

The runtime is Sessions' public server capability. It treats a session as an addressable agent
process, loosely in the Erlang sense: its identity, provider history, workspace, and owned
resources outlive any one execution, and `SessionExecution` is the one live incarnation working
through its mailbox. Callers create, deliver to, subscribe to, wait on, and control sessions here,
and never reach into [session state](../state/AGENTS.md) or a provider.

## Supervision

The end user supervises an ordinary session directly, and a managed feature supervises the sessions
it owns. A supervisor is distinguished by lifecycle authority rather than a special kind of wait:
it decides admission, concurrency, cancellation, recovery, and what to retain, record, or publish
when execution ends. The runtime supplies the process mechanics and exact completion receipts.
Scenario policy stays with its owner rather than entering an enum, a strategy interface, a generic
supervisor abstraction, or an alternate execution model.

## Operations

- **Create** binds a draft's public ID to a provider through its first message, without changing
  workspace identity.
- **Recreate** gives a session a fresh history under the same public ID, as an Automation's next run
  does. It takes creation's message and options, deletes the previous session without publishing
  the deletion, so clients see a replacement, and removes the replacement if creation fails. The
  caller chooses the model, and the role resolves from ownership. Automations owns its rule against
  overlapping runs.
- **Deliver** sends to an existing session. Once a session has history, resume isn't a separate
  operation: the runtime starts an idle session's next turn or queues behind an active one, and
  callers never choose, though a delivery to an active session may ask to join its running turn.
- **Subscribe** brings a subscriber current from a revision, then streams the run until it ends.
  Callers deliver without subscribing and subscribe separately, from the revision they held before
  delivering. That replays the whole turn, so a fast first event can't fall between the two requests.
- **Wait** resolves with `completed`, `failed`, or `timed_out`. A delivery receipt binds its caller
  to the exact execution it started. A wait by session ID covers the live or latest persisted
  execution, and also work a managed feature announced before its execution exists, which
  [Workers](../../../workers/AGENTS.md) uses. A timeout ends only that caller's wait, never the
  session.
- **Control** covers abort, steering or cancelling queued input, rewinding an idle conversation,
  rename, worktree operations, and deletion.

## Policies

**The mailbox.** Steering sends a queued user message into the running turn instead of opening a
turn of its own. A `background` status means the assistant is ready while background work keeps
the execution alive, so queued input drains without finishing it.

**Artifacts.** Files' artifact watcher outlives every execution. A live stream learns of artifact
changes through canonical events, and an idle snapshot lists its files when loaded, so streams
neither own watchers nor wait for artifact discovery when a turn completes.

**Teardown.** Deletion removes owned sessions, settles any live execution, then hands every resource
to the state registry. Runtime callers never release execution state or adjacent resources
themselves.

## Boundaries

- The session server functions validate transport input and delegate here, and
  [Providers](../../../providers/AGENTS.md) owns native translation.
- Transcript continuity belongs to the session event stream. Never add replay to the shared update
  stream's broadcast or read a session's state from it.
