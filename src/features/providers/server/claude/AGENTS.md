# Claude Agent provider

The official Claude Agent SDK runs the owner's installed `claude` executable with its login. This
provider owns no database, sidecar files, or durable metadata. History is the CLI's own transcript,
read back through the SDK on every request.

Each attached session is one SDK query, which owns its CLI subprocess until Sessions disconnects
it. Catalog, skill, and subscription reads each use a short-lived query. Native
`session_state_changed: idle` ends a session's work and follows background agents and their
notifications. It doesn't wait for the main thread's background shells, so one that finishes later
wakes the session again.

## Native limits

Conversation rewind remains unavailable: native `rewindFiles()` changes files, and `forkSession`
creates another native session. A `resumeSessionAt` resume (even with `resumeDropsTurn`) leaves
history unchanged until a new message branches from that point, and a later plain resume continues
the old branch. The CLI's own `rewind_conversation` request is not exposed by the SDK (checked with
SDK 0.3.302). None implements the in-place conversation-only rewind contract, so messages project
`rewindable: false`.
