# Session State

Session state is the server authority around a session's canonical model: provider connections,
durable identity, snapshots, activity, worktrees, and teardown. It connects provider history and
session-owned resources to the one live runtime without becoming a second source of transcript
truth. Other features drive sessions through the [runtime](../runtime/AGENTS.md). Channels and the
application's managed-session and configuration modules read activity and session records here,
but never write them.

## Activity

`activity.ts` is the only writer of session activity. The runtime reports execution, clients mark
a session read, and every change passes through the shared activity reducer.
