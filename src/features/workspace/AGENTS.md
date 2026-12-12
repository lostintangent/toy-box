# Workspace

Workspace is Toy Box's application composition feature. It owns three sibling capabilities:

- the shared update plane: Workspace's own shared facts, plus the update stream and sync that carry
  every feature's events to that feature's caches;
- the server resource: this server's identity and name, the release it runs, its peers, and
  updating and restarting into a newer release; and
- the shell: the browser-local composition of feature-owned panes into the desktop, mobile, and
  Hyper layouts, with the commands, palette, and dialogs around them.

Workspace is the highest-level feature. Sibling features contribute facts, panes, and commands, and
the main route assembles the product from them. Features in turn import a few narrow capabilities
from Workspace, none of which names a feature: the event plane (`broadcast` on the server, and
`applyWorkspaceEvent`, `optimisticMutation`, and `workspaceConnection` from `sync.ts`), connection
leases, the pane model with its surface's `reveal`, and bounded reads and posts to peers. The shell
mechanics Workspace keeps in `src/shared` (panes, sidebar, commands, and dialogs) import no feature
at all. Workspace also stewards the server core in `src/server` and the binary in `src/cli`, which
has [its own guide](../../cli/AGENTS.md).

## Shared state

The root AGENTS.md describes the update plane. Workspace's part in it is staying out of every other
feature's truth:

- `WorkspaceState` holds only the facts Workspace owns: settings, saved drafts, environment
  capabilities, and the installed release. Every other feature's shared state, such as Sessions'
  activity or Apps' definitions, lives in that feature's own Query cache, and each server value has
  one owning cache. A consumer that needs several composes those caches directly rather than
  reading a Workspace copy.
- The workspace reducer changes only Workspace's facts, such as clearing a deleted session's draft.
  It never performs a feature's persistence or lifecycle work, and a hint such as `session.touched`
  is a no-op there that the owning cache recovers from.
- Pane topology, focus, layout, and client identity are browser-local and never enter the server
  projection.

## The server

Each server installs new releases on its own, at boot and every six hours when a package manager
owns its install, but only its owner restarts it into one, since a restart ends live turns and
terminals. A restart is pending exactly while an installed release differs from the running one, as
`isRestartPending` decides for every client.

Peers are the owner's other devices on this server's tailnet. Each read asks Tailscale, nothing
stores them, and readers keep only those that answer as Toy Box servers. Only the web app fans out
to peers. Each server's own update and restart stay local, so no request bounces between servers.

Native clients reach the server resource at `/api/v1/server`:

| Route                         | Effect                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------- |
| `GET /api/v1/server`          | answers `{ id, name, accentColor, timeZone, version, installedVersion, peers }` |
| `PATCH /api/v1/server`        | changes only the `name` or `accentColor` it names, and answers the server       |
| `POST /api/v1/server/update`  | answers the server once the install finishes                                    |
| `POST /api/v1/server/restart` | answers 202 before the server goes down                                         |

`installedVersion` is `null` when no package manager owns the install, as under `bun dev`, and
both commands then refuse.

## Panes and surfaces

A `WorkspacePane` is presentation, never content. Each feature owns its pane kinds and everything
rendered inside them, and Workspace owns their placement, focus, and publication.

- **Roots.** The workspace URL is just its root panes, at most four, and Inbox shows when there are
  none.
- **Linked panes.** Any pane can publish linked panes, such as a session's selected artifact,
  canvases, and child sessions, through a browser-local graph its surface owns. The graph holds
  composition only and never copies transcripts, messages, file content, or app state.
- **Surfaces.** Main and Hyper are independent surfaces, each with its own focus and publication
  graph over the same hosts and pane views. Main's roots come from the URL, and Hyper's are its
  session and the apps opened in it. Pane content reaches either one through its surface's `reveal`.
- **Hyper** is a managed session's mini-workspace. Promoting it clears `hyperSessionId`, which
  keeps its transcript and live runtime and hands its lifecycle to the ordinary workspace.

The route is the composition root. It owns the roots, shared state, and commands, while the
responsive layouts and pane hosts own only placement, geometry, and transient presentation.

## Commands and dialogs

- A command is defined beside the state it acts on, and its ID names the capability
  (`files.browse`), not the module that defines it. Each feature defines its items' commands once,
  in its `commands.tsx`, and its sidebar menu, palette row, and every other menu for the item render
  that same list.
- Renaming and deleting reuse the shared `NameDialog` and `DestructiveConfirmationDialog` with the
  feature's own copy and mutation options, so the dialog host needs no branch per feature.
- A delete closes no pane itself. The route closes any root whose session, Channel, or app left its
  catalog, in every tab.
- The palette composes feature queries with the provided commands. What it calls ready for you
  follows each feature's own attention rule rather than one of its own.

## Ownership and extension

Every `/api/v1` handler that isn't a stream answers through `respond` in
[`src/shared/server/http.ts`](../../shared/server/http.ts): a value as `no-store` JSON, nothing as
204, and a `Response` as itself. A malformed request answers 400 "Invalid request.", a
`NotFoundError` 404, and any other `RefusalError` 422, each as `{ error }` in words a client can
show. Anything else is logged and answers 500 "Unable to …", never an internal message.

- To add a pane kind, declare its parameters in the owning feature's model with a constructor that
  names its content's key through `createPane`, then add the kind to that feature's `panes.tsx`,
  with a `root` if users can open it from the URL.
- To add a workflow, compose existing panes and choose its host, surface, and session interaction
  mode.
- To add a workbench command, define it in `commands.ts` over route state. The palette, shortcuts,
  and any `CommandButton` that references its ID pick it up.
- A cache that reduces events into a query declares it as a `reducedQuery`, and a mutation whose
  effect is one event the server broadcasts, such as a delete, is an `optimisticMutation`.

## Invariants

- Feature state remains authoritative; Workspace is an aggregate projection and composition shell.
- Pane IDs describe mounted content identity, and React keys follow them when content must remount.
- Passive previews may stream live work but must not acknowledge it as read.
- Secondary session surfaces must not recursively publish linked panes.
- Pane content publishes through its current surface and must not choose between Main and Hyper.
- Every session-backed pane carries its `sessionId` so overlays and follow-up stay generic.
