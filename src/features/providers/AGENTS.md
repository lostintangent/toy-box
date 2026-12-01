# Providers

Providers owns the model catalog and adapts each installed agent CLI, with its existing login, to
the shared Sessions model: [Copilot](server/copilot/AGENTS.md) through its SDK,
[Codex](server/codex/AGENTS.md) through `codex app-server`, and [Claude](server/claude/AGENTS.md)
through the Claude Agent SDK. It adds no login and no durable storage. A fact the CLI owns, such as
history, models, sign-in, or its version, is read from the CLI and never stored by Toy Box. Session
catalogs and versions are read on every request, and models and sign-in once per discovery. History
is read only through each SDK or protocol, never by parsing native files, except the workarounds
listed below.

## Boundaries

Sessions consumes the [provider contract](server/provider.ts) for native execution and history. It
owns public IDs, drafts, the binding to native IDs, role policy, tools, instructions, skills,
artifacts, connection retention, queues, completion, and broadcasts. Providers must not reach into
the Sessions registry, runtime, persistence, or resource layout. Copilot and Claude reuse the
public session UUID as their native ID, and Codex allocates its own. Channel Workers arrive as
ordinary session configuration, so providers receive no Agent-specific protocol.

Every consumer of models, from composers and the palette to Apps, Automations, and Channels, reads
this one catalog and `ModelConfiguration` through `getModelChoices` or the query hooks. None adds
another catalog or cache. `/api/v1/models` and `/api/v1/providers` are a public contract for the
native clients. Subscriptions stay a separate route per provider, so one slow CLI can't hold up
the list.

Workspace owns the `defaultModel` and `disabledProviders` settings, and Claude starts disabled.
Disabling a provider hides it and closes its session panes. It doesn't delete history or stop
work already running. Signing out never changes enablement, and sidebar provider filters are local
UI.

## Lifecycle

Server startup begins discovery for each enabled provider, and a disabled one is never started.
Discovery checks sign-in, then reads models, and settles once per provider until shutdown or an
Update, broadcasting `providers.changed` when it does. Catalog reads only peek at it, so a page load
never waits on a CLI. A provider is unavailable when its CLI is missing, signed out without
credentials, failed when discovery throws, and otherwise ready. A failure keeps its native error
visible until an Update or restart rediscovers it, and a signed-out provider keeps its sessions but
offers no models.

An unchanged version after Update doesn't prove the CLI is current, since some installers need
manual updates. Running native processes keep their version, so restart Toy Box after installing,
removing, or updating a CLI.

## Policies

One projector per provider serves both the live stream and history, so a transcript agrees whether
it's watched or reopened, and native types stay inside each implementation. Every provider holds
to the same `SessionEvent` semantics:

- `delta`, `reasoning_delta`, and `tool_output_delta` carry incremental text, while
  `assistant_message` carries complete text and `reasoning` replaces the current reasoning. Native
  block assembly belongs in the projector, so canonical text never mixes the two.
- `context_usage_changed` reports only the root conversation's occupancy against its model's
  window. Subagent usage isn't the parent's.
- `retrying` means a root model request failed and the provider is backing off, until the root's
  next output or the turn's end. Subagent retries stay off the root, except Claude's CLI reports a
  background agent's usage-limit wait there.
- `end` ends the root's native work, and a subagent's failure shows on its agent call. Sessions
  drains its queue before publishing completion, and disconnecting a browser never disconnects the
  provider.
- Live tool output is a preview the result replaces, since native histories keep only results.
  Copilot streams it, Codex streams all but each command's first chunk, and Claude streams none.
- All three compact long conversations automatically, Claude because Toy Box turns it on.
  Transcripts keep every message across compactions, live and in history, except within Claude
  subagent transcripts.
- Optional presentation, such as Copilot canvases, stays in its provider's projection, so shared
  consumers never require every provider to emit it.

Sessions supplies each tool already bound to its session. Every provider registers it with
`toolInputSchema`, the one JSON Schema all models receive, and reports a rejection as a native
failed call carrying the error's message, so the model always sees why a tool failed. Providers
report Toy Box tools as plain tool calls, and Sessions applies their policy live and on replay.
Native permissions follow Toy Box's trusted-owner policy, so a new approval flow belongs in the
Sessions contract before any provider exposes one. Imported conversations keep their native tool
catalog with best-effort support.

A model's identity is `{ provider, name }`, since catalogs can share names. A session keeps its
provider and can switch models within it between turns. Sessions calls `setModel` only when a
turn's model differs, and each provider emits `model_changed` with the model it applies. Context
tiers are offered only for Copilot. Codex doesn't restore a `model_context_window` override on
resume, and its history and catalog omit windows. Claude's `CLAUDE_CODE_DISABLE_1M_CONTEXT` cap is
neither in history nor restored.

A subscription shows only the limits the signed-in account reports, never invented ones.

Projector changes are proven with real SDK fixtures and replay tests, never hand-written events.
See the [golden tests](../../../tests/AGENTS.md) for adding a fixture.

## Upgrades

No test spawns a native CLI, so an SDK or CLI upgrade is verified only once the installed CLIs
complete a real handshake the way the server launches them:

1. `copilot --version` matches the CLI pinned in
   `node_modules/@microsoft/copilot-sdk/dist/cliVersion.js`.
2. Each provider discovers its models through the production modules, which skip the settings
   database. A protocol mismatch or failed start throws its native error:

   ```sh
   bun -e 'import { sessionProviders, stopProviders } from "@providers/server"; for (const p of sessionProviders) console.log(p.id, (await p.isSignedIn()) && (await p.listModels()).length); await stopProviders()'
   ```

Then check the workarounds below.

## Native workarounds

Code that compensates for a native SDK or CLI defect starts with a `Workaround` comment naming the
version where the defect was seen and when the code can be removed. Each one is listed here, so
check the list whenever a provider is upgraded:

- Claude resume (`server/claude/provider.ts`): the CLI never restores reasoning effort, and it
  restores the model only when it recognizes it, falling back to its default otherwise (seen
  through CLI 2.1.328). Resume starts with the model and effort of the last reply in history instead. A
  session with no successful reply still starts on the CLI default. Remove once the CLI restores
  both itself.
- Claude transcript directory (`server/claude/history.ts`): `getSessionInfo()` reads `cwd` only
  from a transcript's first 64 KB, so a large first message hides it (seen through SDK 0.3.333).
  `readSession` reads the first transcript entry that records one instead. Remove once the SDK
  finds it itself.
- Copilot computer use (`server/copilot/client.ts`): headless SDK servers load no bundled
  plugins (seen through CLI 1.0.117), so the client registers the running CLI version's cached
  computer-use plugin at start and the CLI applies the user's opt-in. Remove when headless servers
  load bundled plugins.
- Claude abort (`server/claude/connection.ts`): `Query.interrupt()` is typed without the
  `cancelQueued` option its runtime sends as `cancel_queued` (seen through SDK 0.3.333), so Stop
  expects a type error to cancel queued steers. Typecheck fails once the SDK types the option.
- Claude abort background shells (`server/claude/connection.ts`): `Query.interrupt()` leaves
  `local_bash` shells running (seen through CLI 2.1.328), so Stop calls `stopTask` for each live
  id from `background_tasks_changed`. Remove once interrupt ends those shells.
- Copilot and Claude delete (`server/copilot/provider.ts`, `server/claude/provider.ts`): a history
  that is already gone is reported only in the error's message (seen through Copilot CLI 1.0.117 and
  Claude Agent SDK 0.3.333), so `delete` matches that message to resolve. Remove once each reports
  it with a code.
- Copilot resume effort (`server/copilot/provider.ts`): resume keeps the session's last reasoning
  effort when its configuration names none, even one the resumed model rejects, so every turn
  fails (seen through CLI 1.0.114). A resume whose model has no effort reads the native one and clears
  it with a model switch. Remove once resume clears it.
- Codex abort (`server/codex/connection.ts`): `turn/interrupt` stops only one thread's turn (seen
  through CLI 0.172.0). Stop interrupts each loaded subagent with an empty `turnId`, the app-server's
  startup interrupt, so it needs no subagent turn IDs. Replace it with `thread/interrupt` once
  openai/codex#40953 ships.
