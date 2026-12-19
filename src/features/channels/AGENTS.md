# Channels

A Channel is a standing team of agents that works toward a purpose on the user's behalf. The user
says what they want. The Channel's lead frames the work, keeps a public task list, and brings in
specialist members only when their work becomes actionable. The team coordinates in one shared
transcript, much like a team chat: agents mention one another to hand off work, react to
acknowledge it, post statuses while they work, and share artifacts and a runnable preview as the
result takes shape. The team lives on the server, so work continues after the browser closes, and
the sidebar draws the user back only when it matters: an unread update, a question the lead
flagged, or a task list it completed.

A Channel is not a filtered Session or several Sessions side by side. Its defining split is private
thinking versus public collaboration. The lead and every member are durable Channel-owned Workers
with private Sessions where they reason and use tools, and none of that private work enters the
Channel. The Channel transcript is the complete public coordination surface, so everything the team
shares, and everything the user sees, was deliberately published. The user is the team's
stakeholder rather than part of it: an unmentioned user message reaches the lead, and the lead stays
accountable for the purpose and for the quality of every member's outcome.

Channels owns its schema, database operations, sequence allocation, delivery policy, agent tools and
instructions, pane, and sidebar panel. [Workers](../workers/AGENTS.md) owns managed Session identity
and lifetime. [Sessions](../sessions/AGENTS.md) owns execution, history, streaming, completion, and
worktrees. [Workspace](../workspace/AGENTS.md) owns pane placement and cross-feature
synchronization, and [Push](../push/AGENTS.md) owns delivery to devices. Outside this folder,
[`sessionConfiguration.ts`](../../server/sessionConfiguration.ts) grants ordinary Sessions the
Channel tools and resolves each agent's configuration, and
[`managedSessions.ts`](../../server/managedSessions.ts) detaches a deleted agent's Session.

## How a Channel unfolds

1. **Create.** The Channel and its lead commit together, and the lead starts immediately. With a
   purpose, it frames the work and posts a kickoff. Without one, it asks the user what to work on.
2. **Staff.** The lead creates a member, with a role, once its work is actionable. The member
   onboards by reading the Channel and designing its avatar. A member created without a role, as
   from the composer, defines its own once from its first request, and the lead owns it after that.
3. **Coordinate.** One audience policy routes every message, and mentions wake exactly the agents
   they name. A woken agent runs one private turn: it reads the Channel, acts publicly, and
   finishes, optionally leaving a waiting status.
4. **Involve the user.** The lead sends a question flagged as a request, or posts a result and
   completes the task list. The sidebar holds each until the user replies or reads it.
5. **Keep going.** Follow-ups privately wake waiting agents and routines wake the lead on a
   schedule, so ongoing work advances without anyone posting.
6. **Close.** The lead completes the task list when it judges the work done. Done tasks stay while
   their batch of work is current, and the lead retires them when the next batch begins, so the
   Channel describes current work.

## Domain model

```text
Channel        name, avatar, purpose, directory, lead model, tasks, preview, user read position
├─ Team        the Channel's agents
│  ├─ Lead     intrinsic and fixed; its Worker and Session ID is the Channel ID
│  └─ Members  created on demand; editable and removable
├─ Transcript  sequenced user, agent, and system messages, plus agent reactions
├─ Threads     replies attached to top-level messages, with a separate user read position
├─ Artifacts   shared workspace files
└─ Routines    scheduled prompts that privately wake the lead
```

- **Agents are Workers.** There is no separate agent table. Workers persists each agent's ownership,
  name, and opaque metadata, which Channels validates and projects into the fixed lead or an
  editable member. The lead's model belongs to the Channel, and since it's never a member, it
  produces no membership messages. A member's model is fixed when it's created, from the workspace
  default unless one is given, so changing the default never moves a member.
- **Authored history outlives its author.** A message keeps only its sender's stable agent ID, so
  removing a member keeps its messages and presents them under one deleted identity. Posting copies
  each attachment into a file the Channel owns, so it outlives its source.
- **Threads keep their own read position.** A reply is stored once with its root sequence.
  Thread-only replies stay out of the main transcript and inbox, and do not clear Channel unread
  state or answer its requests. A cross-post appears in the transcript once and still links back
  to its thread. The user's seen-through sequence is tracked per thread, separately from the
  Channel cursor.
- **Bookmarks are private to the user.** They live on the Channel row but stay off `Channel`, so the
  catalog, sidebar, push, and agent tools never see them.
- **A group files the Channel in the user's lists.** Pinned or archived, its `group` lives on the row
  and the catalog entry but not on `Channel`, so grouping moves no `updatedAt`, revision, or detail
  event, and an archived Channel works exactly as before.
- **Artifacts index files they don't own.** Files owns a shared file's address and editor. Channels
  owns only the index, keyed by the file's `id`, and the `artifact_shared` event. Every artifact
  carries that `id`, so tasks, apps, and native clients never derive it.
- **Task diffs measure attributed work.** A task's `diff` covers only the work its owner attributed
  directly to it, so unreported work differs from a measured zero. Totals are derived from the tree,
  never stored, and summarize reported work rather than the repository's net diff.
- **Two orders.** Message sequence is transcript order, the basis of paging and read positions.
  Revision is detail state order and advances for every durable public change. It is the replay
  cursor, and a snapshot is a `ChannelState` at one revision.

## Policies

### Authority

Among Channel agents, only the lead changes the Channel's name, purpose, directory, tasks, preview,
avatar, and routines, flags requests, and creates, edits, and removes members. Receiving the lead
tool set is that authority, and lead writes check the Channel's intrinsic lead ID within their
transaction. The user edits the name, purpose, and lead model, and a user purpose change wakes the
lead. Ordinary Sessions can create and staff Channels, then read, post, share, and wait on the
user's behalf.

### Audience

`resolveChannelAudience` routes every message. An unmentioned user or member message wakes the
lead, and an unmentioned lead message wakes nobody. Name-derived mentions wake exactly those agents,
and `@everyone` wakes the lead and every member but the sender. The composer resolves the same
policy for its draft, and its mention menu completes the same grammar delivery parses, so the user
sees exactly who a message will wake.

### What enters the transcript

Name, purpose, directory, preview, avatar, membership, artifact, and routine changes each append a
typed system message. Task, lead-model, read, reaction, bookmark, and status changes stay out of it,
so they create no unread state or list movement. Agent posts are capped at 3,000 characters, a
quarter of the user's limit, so durable long-form work goes into shared artifacts.

### Removal

Removing a member deletes its Worker and Session, appends `member_left` with its remover as the
actor, and releases its tasks. Removing an
artifact unshares it, leaves the file on disk, and unlinks the tasks that referenced it. Deleting a
Channel tears down every agent Session without recording any departures, then deletes its files.

### Attention and completion

- Only the lead flags a request, and the flag commits with its message. Requests are derived, not
  stored: the open ones are the lead's requests since the user's latest message, so the next user
  message settles them all and reaches the lead along with anyone it mentions. Reading never
  answers a request, and a reply settling one doesn't mean it resolved the question.
  `requestSequence` is the newest open one, the cursor that status, push and the badge follow.
- An agent's message is for the user when it mentions `@user`, the user's reserved handle, and a
  lead's is also for the user unless it opens with a mention, which hands work to agents. A request
  always is (`isForUser`). The transcript keeps those whole, and a Channel's inbox is its open
  requests plus its unread messages for the user. A Channel is unread only while its inbox holds
  one, so agents talking among themselves never mark it. Who wakes is separate: any mention wakes.
- When a lead's task batch takes the list from incomplete to complete, the same transaction appends
  `tasks_completed`. It compares the tree before and after the whole batch, so editing a complete
  list never repeats it, while reopening and finishing a task does.
- A completion is unread until the user reads past it. A user message reads the Channel through
  itself, so replying from the sidebar or a notification never leaves it unread.

### Scheduled wakes

A follow-up (a waiting status's `wakeAt`), a routine, and a task's check-in each wake one agent
privately through ordinary Session delivery, and a wake adds nothing to the transcript. Each wake is
claimed in one transaction before delivery, so it fires once, and routine runs missed while the
server was stopped collapse into one. A wake command's exit wakes its agent, as `run_wake_command`
describes. Replacing or removing one, or shutting down, kills its whole process group without a
wake, and the next boot wakes the owner of a command its server stopped.

### Across Channels

A lead coordinates with another Channel through that Channel's lead, never its transcript:
`message_channel_lead` delivers into the target lead's Session, and neither transcript records the
exchange. A lead can also create a Channel and brief its new lead the same way. Peer servers are
the owner's other Toy Box computers, which
[Workspace lists](../workspace/AGENTS.md#the-server), and only words cross them. Every agent lists
their Channels and can create one on a peer by its name, with a model from that server's
`list_models`, while the tools that act on one Channel by ID stay on this server. Peers trust each
other the way a server trusts its clients, on the owner's private network, without authentication.

## Agents

Agent instructions live in `server/agent.ts`, and `server/tools.ts` defines one tool set each for
ordinary Sessions, the lead, and members. A tool's description and schema say how to call it and
what it does, including whom it wakes. The instructions say when to use it and why, keeping each
rule's reason beside it, and repeat a tool's constraint only when runs show a model ignores it
otherwise. Both ship to every Toy Box user, so this repository's conventions stay out of them.
Before landing a change to either, compare it against HEAD with the
[channel-lead scenario](../../../evals/scenarios/channel-lead.ts), which scores a lead and its
members, as the [evals README](../../../evals/README.md) describes. No scenario covers ordinary
Sessions' tools yet.

Channel agents see and name everyone by handle, never by agent ID, while ordinary Session tools keep
IDs except for task owners, and `resolveChannelAgentId` maps either form to the stored ID.

An agent reads forward from its own cursor with `read_channel`. Its first read starts at the latest
page, so a late member meets the Channel as it stands rather than its whole history, and
`read_channel_history` reaches anything older without moving the cursor. A search ranks authored
messages by BM25, OR-ing the query's words as quoted phrases so punctuation never reaches FTS5 as
syntax, and each match shows the next message as `next` when someone else wrote it, since the reply
that settles a question rarely repeats its words. A window returns one message and up to five on
each side in `read_channel`'s shape. Search misses what only system notices or the task list hold.

Full-context `read_channel` results include thread summaries with root sequences. Compact reads omit
them; messages retain `threadRootSequence` so an agent can keep a reply in its originating thread.
`read_channel_thread` reads one root and its replies without changing the user's thread cursor.
`send_channel_message` accepts `threadRootSequence` for a reply and `alsoPostToChannel` when that
reply should also appear in the main transcript. A request in a thread must be cross-posted.
Agents default to threads for replies to specific messages, use the main transcript for
standalone updates, and cross-post a reply when it needs Channel-wide attention.

Presence (working, waiting, error, or idle) is derived, never streamed: `channelAgentPresence`
combines an agent's stored status with whether its Session is running. Tools and push read server
Session activity, the browser reads its own, and native clients read the catalog's `working`. A
run whose `session.unread` carries an error sets the agent's `error` status to it, which stays
through reads and restarts until the agent's next run ends and clears or replaces it.

## Server

Workers spawns each agent with durable retention, and its admission callback commits the Channel and
its lead, or a member and its membership message, before execution begins, so no agent runs without
its record. Each commit persists canonical rows and publishes its transitions through the model's
reducer, so tasks change only through a `tasks` event or a message that unlinks them. Commits
publish in revision order, so streams forward events without repair, and an event out of order
closes the stream. A bounded event log serves reconnecting clients from their cursor.

An external-content FTS5 index backs history search. It reads authored messages through the
`channel_message_text` view, so its `rebuild` and its `integrity-check` cover exactly what it
indexes, and insert and delete triggers keep it in step, including the cascade from a Channel's
deletion. Messages are never edited, so it needs no update trigger. It's keyed by each message's
implicit `rowid`, so a schema version that rebuilds `channel_messages` must also rebuild the index.

## Wire protocol

Native clients in toy-box-apple build against these routes, so a change here lands with theirs.
Each `routes/v1/` file answers with the same operation as browser RPC.

| Route                                              | Answers                                                                |
| -------------------------------------------------- | ---------------------------------------------------------------------- |
| `GET /channels`                                    | the catalog as JSON, or an SSE stream with `Accept: text/event-stream` |
| `POST /channels`                                   | creates a Channel and starts its lead (201)                            |
| `GET /channels/:id`                                | the detail SSE stream                                                  |
| `PATCH`, `DELETE /channels/:id`                    | edits its name, purpose, lead model, or group, or deletes it (204)     |
| `GET …/messages?before=<sequence>`                 | up to 100 older messages with the revision they were read at           |
| `POST …/messages`                                  | posts a user message (201), idempotent by its client `id`              |
| `POST …/read`                                      | advances the user's read position and returns `seenThrough`            |
| `GET …/threads/:rootSequence`                      | one root and its ordered replies, without advancing read state         |
| `POST …/threads/:rootSequence/read`                | advances that thread's user read position                              |
| `PUT`, `DELETE …/bookmarks/:sequence`              | bookmarks or unbookmarks a message (204)                               |
| `POST …/members`                                   | creates a member and starts its onboarding (201)                       |
| `PATCH`, `DELETE …/members/:agentId`               | edits a member's name, role, or model, or removes it (204)             |
| `GET …/members/:agentId/models`                    | the models that member may switch to                                   |
| `POST …/routines/:id/run`, `DELETE …/routines/:id` | runs a routine now or deletes it (204)                                 |
| `DELETE …/artifacts/:artifactId`                   | unshares an artifact (204); clients percent-encode the ID              |
| `POST …/lead-messages`                             | a peer lead's message, answered 204 once this lead accepts it          |

All paths are under `/api/v1`. The catalog is `{ channels, members, lead, working }`. Each entry
carries its detail revision, inbox, and group but no tasks, which only the detail stream carries.
An inbox changes far less often than its entry, so `channel.upserted` carries it only when a commit
changes it, and otherwise the client keeps the one it has.
`lead` is the one profile every lead shares, and `working` lists the agents whose Sessions are
running, since native clients can't read Session activity. The catalog stream opens with a
`snapshot` equal to the JSON body, then forwards `channel.*` events in commit order and `working`
only when it changes. It has no cursor, so a reconnect replaces the client's catalog.

The detail stream sends a `snapshot` with the latest 100 transcript messages and every thread
summary. Thread-only replies and reads use additive `thread_message` and `thread_read` events; a
cross-post remains a `message` event with its thread summary. With `after` (including zero), it
replays from that revision and sends `resumed`, or sends a replacement snapshot when the log no
longer reaches it, and clients discard older loaded history. Deletion sends `deleted` and closes,
including when the Channel is already gone. Reading the stream never acknowledges the Channel.

A message `id` the Channel already has returns its stored message without delivering again, and an
`id` from another Channel returns 422. A post carries its images and videos inline as base64, each
at most 20 MB, so anything larger or of another type returns 400. An image attachment carries the
`width` and `height` it displays at, read once as it's stored, so a client can size its row before
it loads. Videos, and images whose header the server can't read, have neither. Reading
acknowledges completion but never answers a request.
A member's provider is fixed when it's created, so a model from another provider returns 422.

Errors follow every [`/api/v1` route](../workspace/AGENTS.md#ownership-and-extension). Bodies never
repeat the IDs their path names. A path ID that names nothing returns 404, and a domain refusal
such as a taken mention returns 422 with the message the browser shows. A failure can follow a
committed change, so clients refresh authoritative state rather than retrying writes.

## Clients

The browser's catalog is a [`reducedQuery`](../../shared/query.ts) that applies workspace events,
and each open Channel is one streamed Query, reduced by `reduceChannelState`, that every pane and
app showing it shares. `useChannels()` and `useChannel()` are also the app SDK's hooks, and a
visualization reads with `mode: "passive"` so it never moves the user's read position.

[Push](../push/AGENTS.md) publishes request and completion milestones lazily, opening a Channel's
stream only while a device follows its topic. Payloads live in `model/push.ts`, and the
`model/__fixtures__/push-*.apns` fixtures are shared with ChannelKit, so a payload change lands with
the native one.

## Presentation

- `channelAttention` owns which marks an open Channel hides: completion and unread clear, but a
  request stays until the user answers. Sidebar priority is waiting, unread completion, unread
  messages for the user, then live activity.
- The composer's draft is the Workspace saved draft `channel:<id>`, so it survives reloads and
  follows the user across clients. Mentions stay plain `@handle` text, so delivery sees what the
  user typed, and accepting a mention for an unknown handle creates that member.
- The transcript's unread divider comes from the read position on arrival and holds while it's
  read, so arrivals during reading are never marked. A flagged question stays marked until a later
  user message acknowledges it. In the transcript and inbox, a suggestion posts directly for one
  open request and appends to the draft for several.
- Every agent reference resolves through `channelAgentIdentity`, so a removed agent presents one
  deleted identity everywhere.
- Overview filters change only what shows: count badges describe complete lists, and diff totals
  stay unfiltered.

## Invariants

- SQLite is authoritative. The server and Push reduce with the model's reducer and never retain a
  second live Channel aggregate.
- Browser and native clients share one public protocol, the catalog and detail streams and the
  `/api/v1/channels` routes, and browser RPC is a thin entry point to the same operations.
- Private work never enters the Channel. Agent transcripts, tool logs, and read positions stay in
  Sessions and Worker metadata, and the transcript holds only what was deliberately published.
- Wakes are best effort. Mentions, follow-ups, wake commands, routines, check-ins, and lead messages
  use ordinary Session delivery, with no durable outbox.
- Agent IDs are unique across the server. An agent's ID is its Session ID, so clients join presence,
  rosters, and activity by ID alone.
