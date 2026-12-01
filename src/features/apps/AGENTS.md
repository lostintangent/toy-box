# Apps

Apps are trusted React surfaces, each one TSX component written against `@toy-box/sdk`, that
compose ordinary sessions, files, and panes. They come in two ownership models:

- An **artifact app** is an ordinary session-owned `.toy` file. Its source is its only durable
  value. It has no manifest, registration, instance, saved state, shares, or Workers, and needs no
  registry, because the file's identity already names its session and path.
- An **installed app** is a durable, reopenable surface. Its `AppDefinition` is an `app.json` and
  `app.tsx` pair under `~/.toy-box/apps/<id>/`: code, metadata, a state contract with its default,
  the MIME types its instances accept, and the file extensions it opens. An `AppInstance` is one
  saved use of a definition, kept in SQLite with its own title, color, JSON state, and revision.
  An `AppShare` is immutable, MIME-typed JSON offered to one instance and kept until it's consumed.

Apps owns the definition registry, the `apps` and `app_shares` tables, the compiler, the public SDK
and its browser runtime, the panes that mount apps, the agent tools, and the bundled
`create-toy-box-app` skill, whose `references/runtime.md` documents the SDK for authors.
[Files](../files/AGENTS.md) picks an editor pane's renderer, mounting `ArtifactAppPane` for a
session `.toy` file and `AppEditor` for an extension that `definitionOpening` finds a definition
for.
Workspace mounts the Apps sidebar, lists saved apps and their commands in the palette, and opens
them as panes with `createAppPane`, including in Hyper. [Workers](../workers/AGENTS.md) admits an
app's Workers against `AppDatabase`.
[`sessionConfiguration.ts`](../../server/sessionConfiguration.ts) gives every session the lifecycle,
artifact, and state tools, and scopes the state tools to the owning app inside an app's Worker. The
[CLI build](../../cli/AGENTS.md) stages the SDK's declarations and the app dependency catalog for
the standalone compiler.

## How an installed app unfolds

1. **Register.** In a running server, editing a definition's files changes nothing until it's
   registered. Registration reads the files, validates the state schema and default, typechecks the
   TSX against the schema-derived `useApp()` type, and compiles it. Only a complete candidate
   becomes the active revision and emits `app.registered`, so invalid or half-edited files never
   replace the process's last-known-good revision, while the files stay the durable authority.
   Installing from a Gist follows the same contract, then writes the files and creates the first
   instance.
2. **Load.** A new server process discovers the definition files that parse, without compiling
   them, and compiles a revision the first time an instance asks for its bundle.
3. **Use.** Creating an instance seeds its color and state from the definition. Every instance write
   is revision-checked. A share is checked against the MIME types the target's definition accepts
   and stored for that target, so it arrives even while the target is closed.
4. **Delete.** Deleting an instance removes its pending shares and deletes its Workers, while the
   ordinary sessions it created stay. Uninstall refuses while any instance still uses the
   definition.

A definition that opens a file extension renders an ordinary editor pane instead, with no instance.
The file is its only durable value, so `useOpenedFile()` returns the pane's file lifecycle and
`useApp()` is unavailable. An artifact app compiles its current file through the same pipeline,
without saved state, and enters no table, registry, catalog, or app event. `validate_artifact_app`
runs that same path.

## Policies

- **Trusted code, not a sandbox.** Apps run in Toy Box's page with all of its capabilities, so a
  Gist app is trusted code. The import allowlist in `runtime.ts` keeps the contract narrow and
  portable, not safe.
- **Two authorities.** Files on disk own a definition, and SQLite owns an instance, each with its
  own lifecycle. Every definition follows the same editable, uninstallable disk lifecycle, with no
  built-in or reserved IDs.
- **One state contract.** The manifest's state schema drives the default, runtime validation, the
  compiled `useApp()` type, and agent introspection, so authored TSX never restates it. App state is
  small JSON, never a transcript or file store.
- **Composition, not ownership.** Both kinds work through ordinary sessions, files, panes, and
  workspace events, and Apps has no provider branches of its own. Only a saved instance owns shares
  or Workers, and shares carry content while only sessions execute messages.

## Changing the SDK

`sdk.ts` is the complete public authoring contract, and every app on disk compiles against it each
time a server process loads it. A change updates, together:

1. `sdk.ts`, the declared surface.
2. `components/runtime/sdk/`, its browser implementation, which `components/runtime/libraries.ts`
   checks against `sdk.ts`.
3. `runtime.ts`, only to add an importable module, since its catalog drives both the compiler's
   allowlist and the browser bridge.
4. The skill's `references/runtime.md`, which authors and agents read instead of the source.

The compiler virtualizes `@toy-box/sdk` from `sdk.ts`, and the CLI build follows its declaration
graph, so neither changes for an ordinary addition. Breaking a shipped author API is the user's
decision, since apps already on disk and in Gists would stop compiling.
