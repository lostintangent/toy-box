# Sessions

A session is Toy Box's foundational unit of conversation and agent work: an addressable agent that
runs on the server, outlives the browser that started it, and serves any number of clients and
callers. Automations, Inbox, Workers, Hyper, Channels, and apps compose sessions rather than
introducing another transcript or execution model. They may govern a session's lifecycle, while
this feature defines what a session is, how it runs, and how it's shown.

## Where it ends

Sessions owns the isomorphic model and reducer, the server [runtime](server/runtime/AGENTS.md) and
[session state](server/state/AGENTS.md), each with its own guide, validated RPC ingress, the
browser's session queries, mutations, and stream, and the pane, transcript, composer, location
controls, and sidebar list. Inbox, Channels, Workspace, and other features reuse those queries,
previews, location controls, and output pills directly. Its neighbors own the rest:

- [Providers](../providers/AGENTS.md) defines the native contract, implementations, and model
  catalogs, and Sessions uses its model configuration.
- [Workspace](../workspace/AGENTS.md) owns pane identity, placement, focus, and host chrome,
  settings such as `hyperSessionId` and `defaultSessionView`, and saved drafts, which hold each
  session's unsent composer text under `session:<id>`.
- [Files](../files/AGENTS.md) owns the artifact watcher, and Screens owns what a Screen preview
  captures and controls.
- [Channels](../channels/AGENTS.md) owns collaboration identity and `@mention` delivery. It shares
  the composer in [`shared/composers/`](../../shared/composers/), the reference codec in
  [`shared/references.ts`](../../shared/references.ts), the event-stream reader in
  [`shared/sse.ts`](../../shared/sse.ts), the preview reference, and diff stats with Sessions.
- In `src/server/`, [`managedSessions.ts`](../../server/managedSessions.ts) selects the catalog and
  composes managed ownership and teardown, and
  [`sessionConfiguration.ts`](../../server/sessionConfiguration.ts) gives each session type its
  tools and configuration.

## How a session unfolds

1. **Draft.** A new session has a public ID, an artifacts folder, and a catalog entry, but no
   provider. An untouched draft is reused rather than duplicated.
2. **First send.** The first message carries the session's location, its directory and worktree
   choice, and creates provider history that the public ID addresses. The browser shows the session running
   in its directory before creation completes. If the send fails, the browser reads the catalog and
   activity again, because creation may have failed before or after the provider recorded it.
3. **Run.** The runtime holds the one live execution, and messages sent meanwhile queue behind the
   turn unless sent immediately, which steers it. Clients watch through subscriptions, and ending
   one never stops server work. Aborting is a separate operation.
4. **Idle.** The session's truth returns to provider history, and a finished run stays unread until
   an active pane shows it. Reopening rebuilds the session from that history.
5. **Rewind.** An idle conversation rewind never rewinds files. The initiating client refreshes its
   snapshot, and a `session.touched` hint makes other clients refresh theirs and the catalog.
6. **Replace or delete.** Deletion clears the cached transcript. An upsert with a different
   `createdAt` is a new session under the same ID, such as an Automation's next run, and resets the
   same way. The public ID and any mounted pane stay stable.

## Domain model

- **Identity.** Session IDs, including Automation IDs, are plain UUIDs. Imported histories use
  `provider:nativeId`, so the sidebar can tell external sessions apart without inspecting provider
  namespaces.
- **State.** `SessionState` is the reduced transcript and everything derived with it. Providers
  normalize native blocks into explicit events, so the reducer never guesses from overlapping text.
  Its status records provider activity, and the runtime projects the user-facing waiting activity
  from pending blocking questions.
- **Ownership.** `SessionCatalog.ownership` indexes Automation and Worker sessions, including a
  Worker's parent. Generic consumers use it for filtering, draft reuse, editor defaults, and SDK
  classification rather than consulting feature catalogs. Ownership can precede its backing session.
  Automation ownership outlives the backing session until the Automation is deleted, while Worker
  ownership ends with its session. Managed sessions stay addressable for linked children, previews,
  and activity. Hyper is Workspace's `hyperSessionId` setting, not ownership.
- **Activity.** Shared activity says whether a session is running, waiting on a blocking question,
  working in the background, or finished and unread. The same pure reducer runs in the server store
  and every browser, and no entry means idle. Background sessions are live but don't count as
  foreground work. A failed run's `session.unread` carries its error, for supervisors like Channels.
- **Location.** `Session.context` carries the execution directory and the catalog's Git metadata. A
  session with no chosen directory works in its artifacts folder and has no `directory`. Creation and
  parent inheritance carry only the directory and worktree choice, and a worktree keeps its own state.
- **Preview.** `SessionState.preview` references the current runnable result, a URL or Screen ID.
  Replacing or clearing it never stops the application, and only the reference replays.
- **System messages.** A feature tells a session something with one `deliverSystemMessage` call
  from its own folder, pairing what people see (a label and an optional Markdown body) with the
  `prompt` the agent reads. Provider history keeps only the display, so the card replays as it
  streamed, and a deferred message with a `coalesceKey` collapses into a queued one.
- **References.** A prompt names sessions and files in its own text, as `[Title](session:ID)` and
  `[Name](file:PATH)`. That source is self-contained, so drafts, queues, provider history, and copied
  messages keep it, and a relative file path resolves in the receiving session's directory. Only
  encoded references are recognized, and nothing infers one from a bare name or path.

## Policies

### The catalog

The browser's catalog holds the 250 most recent ordinary sessions plus every managed, grouped, and
Hyper session, every session with activity or an unsent draft, and providerless drafts. This bounds
browsing metadata without deleting history, so an older ordinary session outside the catalog doesn't
reopen through a URL until activity or a draft brings it back. The sidebar shows up to 50 ordinary
matches after filtering. Pinned sessions stay visible beyond that, above them, and archived ones
appear below them only when shown.

A session's `group`, pinned or archived, belongs to its record, so every client sees the same one.
Changing it is an edit like renaming: an upsert that leaves `updatedAt` alone, applied optimistically.
Grouping an imported history claims its record with its native creation time.

Worker children nest under their parent, follow its visibility, and don't count toward that limit.
The sidebar and app SDK share the catalog's child selector, so neither needs a Worker query.
Provider-native subagents stay transcript tool calls rather than sidebar rows, and spawning a Worker
never publishes a linked pane. An explicit `open_session` does.

### Browser state and streaming

A session's detail query is its one browser state, shared by every pane, preview, and overlay that
shows it. It subscribes while an enabled observer watches it, so a hidden pane stops watching, and a
pin retains its snapshot without ever watching.

The browser sends one way and subscribes one way. A delivery or Stop carries the detail's query key,
so the subscription waits for it rather than adopting a state that would undo its optimistic change,
and any new operation that changes the turn optimistically needs the same key. A rejected send
counts as never taken: the session returns to its pre-send state and the composer gets the message
back. Once a send is accepted, the server owns the turn. Only the opening subscription fails the
detail. A later failure keeps its state until the next activity hint or refresh resumes it.

A client snapshot carries only the transcript's latest page, about 1 MiB of messages, and earlier
pages load on demand. Everything else in it, such as the diff total, is reduced over the whole
transcript, so derive a whole-session value in the reducer rather than from loaded messages. Agent
tools and Workers read complete snapshots in process.

### The composer

Queued input never disappears: editing a queued message or stopping the turn returns it to the
draft. Every composer host's text is a Workspace saved draft, so it follows the session across
clients. Hosts own their draft text and send targets, and the shared composer owns editing,
completion, and keys. The `@` completion lists the sidebar's own sessions, so managed sessions and
Hyper stay out, and it never scans older provider history or reads transcripts.

## Server

- `server/runtime/` is the public server capability for creation, recreation, delivery, streaming,
  snapshots, completion, queue control, abort, rewind, and deletion. `SessionExecution` stays its
  internal implementation.
- `toolProjection.ts` applies Toy Box's tool policy to every provider's canonical events, both live
  and in history replay, so providers report plain tool calls and hide only their own machinery.
- `providers.ts` prepares provider configuration and binds public and native identities. Providers
  receive prepared directories and question policy rather than deriving them from session roles or
  storage conventions.
- `functions.ts` is the validated browser ingress, and it delegates to the same capabilities that
  trusted orchestration uses.

Automations and Workers build on `@sessions/server/runtime`, and Inbox builds on Workers. They add
scheduling, ownership, admission, and retention policy without importing provider details, snapshot
storage, or the registry. The application modules in `src/server/` compose feature-owned
configuration and teardown over narrow session extension points. Shared workspace projection and
process infrastructure stay outside this feature because they compose several domains.

## Invariants

- One `SessionEvent` model and one reducer must produce the same transcript live, after reconnect,
  and from persisted history.
- Provider-native children are `agent` tool calls: providers keep native IDs private, route child
  activity with `parentToolCallId`, and the reducer stores the child's transcript in
  `ToolCall.subagent`.
- Active truth comes from the live runtime; idle truth comes from provider history. Query snapshots
  are cached `SessionState` values, not another authority or another state shape.
- Queries and mutations are the browser API for session operations; the detail query owns the
  connected stream lifecycle, and nothing awaits its fetch.
- Managed features may govern a session's lifecycle, but they do not redefine session execution,
  transcript state, native event projection, registry, or UI primitives.
- The application rebuilds private Channel agent configuration, including its working directory,
  for comparison between executions. Single-flight runtime acquisition replaces the idle provider
  connection only when that effective configuration changed; active delivery keeps its existing
  session. Callers do not coordinate configuration refresh. This preserves durable history,
  workspace identity, and worktree state.
- Generic workspace composition may render and arrange a session, but it must not copy session
  state into layout state.
