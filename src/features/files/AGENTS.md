# Files

Files turns workspace files into live, editable surfaces. An agent's change appears without reopening the file, a user's edit persists back to disk, and an edit to a shared file tells its owning agent, so iteration runs in either direction. The feature owns file identity, validated filesystem operations, watching, browsing and picking, and the editor pane with its kinds.

## Where it ends

An editor addresses one `WorkspaceFile`: a `session` file, which is an artifact beneath its session's artifacts directory, or a `machine` file at an absolute host path. Clients never encode physical storage. Every read, write, watch, serve, and worker operation carries that address, and one server resolver, `resolveWorkspaceFile`, maps it to a path.

Whiteboard (`.svg`) and Briefs (`.brief`) are host-neutral features that never import Files. Each gets a thin adapter in `components/editor/kinds/` that maps the file lifecycle into its contract. Apps owns `.toy` artifact apps and the installed definitions that open an extension, and Files only resolves which kind renders a file. An SDK canvas is a Sessions `canvas` pane with its own identity, so no part of the file lifecycle applies to it.

Other features use Files through its public surface rather than its storage:

- **Sessions** discovers artifacts through `server/watcher`, completes `#` references from `fileQueries` search, builds linked editor panes with `createEditorPane`, and owns session-file teardown.
- **Channels** turns paths an agent shares into file addresses with `workspaceFileFromAbsolutePath`, and a client matches the `file:` links agents write with `sessionFileFromPath`.
- **Apps** hands a pane's `useFile` state to an app as `useOpenedFile`, and uses `FilePicker`, the mutations, and file reads.
- **Inbox** opens artifact results as editor panes. Inbox and **Workers** resolve paths through `server/paths`.
- Any feature brings a file forward with `useRevealFile` and offers "Open a file" with `OpenFileDialog`, so none reveals an editor pane itself.
- `server/tools.ts` is the agent's file ingress.

## How a file unfolds

1. **Open.** A pane's identity is the file's `workspaceFileId`, so opening a different file remounts the whole lifecycle while a mode change keeps it. Its mode is `read` (presentation only, though Markdown comments still persist), `edit` (saves without telling the agent), or `shared` (saves and tells the agent).
2. **Read and watch.** `useFile` reads the file, then leases a watch to the tab's workspace connection. Every change after that arrives as a `file.changed` or `file.deleted` workspace event.
3. **Edit.** Saves are debounced and serialized per file. Each save confirms the tab's cached copy, so the writer's own change notice is no news to it while every other surface of that file picks it up.
4. **Notify.** Once a shared file's notifying writes pause for 8 seconds, from any tab or pane, its owning session receives one file-edit system message. The file is written first, and the message tells the agent to reread it rather than carrying its content.
5. **Close.** Unmounting flushes pending edits and releases the lease, and closing the tab releases every lease with its connection.

## Invariants

- The file on disk is the only truth. Pane and workspace state hold its address, never its content, so every surface, agent, and worker agrees on one version.
- One resolver maps an address to a path for every operation, so one place decides what a client can reach.
- No surface saves text over a file that isn't text. Such a file reads as null content and never mounts a text renderer.
- A save never resets its writer's buffer, so a keystroke typed while a save is in flight is never lost.
- Each mounted pane runs exactly one `useFile`.
- A machine `.toy` file never executes. Only a session's own artifacts run as apps, so opening an arbitrary host file can't run its code.
- The pane, not the renderer, owns worker inspection and cancellation, so session IDs, preview placement, and cancellation stay out of renderers and apps. A renderer authors its worker's prompt and metadata and interprets that metadata itself.

## Changing it safely

- `WorkspaceFile` outlives a release in Channels' artifact rows and in `?files=` workspace URLs, so treat its shape as a persisted format.
- The `/api/serve/<scope>/<path>` encoding is a contract with the native clients, whose artifact viewer loads the serve URLs Channels hands out and resolves relative resources beneath them.
- `WorkspaceFileState` reaches apps through `useOpenedFile`, whose shape `apps/sdk.ts` declares separately. A change to it is an app SDK change, so coordinate it with Apps.
- A new editor kind is one entry in `components/editor/kinds/index.tsx` plus its own folder. When the editor is a host-neutral feature, keep Files in its adapter and out of the feature.
