# Inbox

Inbox runs background tasks that report back later, with no browser attached. Each task is an
Inbox-owned [Worker](../workers/AGENTS.md), and its entry is a projection of that Worker, so the
entry, its session, transcript, status, and optional artifact share one ID.

Inbox owns result validation, the retention policy, the `send_to_inbox` tool and role
instructions, the `POST /api/v1/inbox` webhook, and the pane. Workers owns persistence, spawning,
cancellation, and deletion, so Inbox has no table and never starts or deletes a session itself.
The session runtime owns execution and completion.
[`sessionConfiguration.ts`](../../server/sessionConfiguration.ts) gives Inbox Workers the tool and
instructions. Workspace shows the Inbox pane when no root is open, opens it from the sidebar
header, whose dot summarizes what the pane lists, and dispatches from the palette. The
[browser extension](../../../browser/AGENTS.md) calls the webhook.

## How a task unfolds

1. **Dispatch.** The pane's Run, the palette, or the webhook spawns a Worker, which resolves with
   its session ID without waiting for the provider, and Inbox announces `inbox.changed`. The entry
   is pending while its Worker is active.
2. **Report.** The agent calls `send_to_inbox` with a message and at most one artifact it already
   wrote. A later call replaces the result without changing the entry's identity or creation time.
3. **Retain.** When the run ends, Workers asks Inbox's retention callback:
   - A clean completion with a result keeps the entry, even when that result can't be read.
   - A clean completion without one deletes the Worker and its session, leaving nothing to show.
   - A failure keeps both and records an error, unless a result was already reported.
4. **Follow up.** A retained entry is an ordinary session the user can continue. Sessions' idle
   timeout releases its connection, and its later turns show through ordinary Session activity.
5. **Delete.** Deleting an entry deletes its Worker. Deleting its session any other way removes the
   entry too, since the entry is that Worker.
6. **Restart.** An entry with no outcome whose Worker is no longer active reads as interrupted.
   Nothing is written back, and it never reruns, since its external effects may already have
   happened.

## Policies

- **No retry flow.** Inbox doesn't store launch input. A failed task keeps whatever history the
  provider recorded, so a failure before that history exists may leave nothing to recover.
- **Unreadable results stay visible.** A stored result that doesn't parse reads as an error instead
  of failing the list. It exposes no artifact path and links to its session, where a follow-up can
  report a valid result.
- **One status source.** Entry, session, and workspace status always agree. Presentation combines
  entries with Worker and Session activity, and Inbox never adds an execution model or a status of
  its own.

## The pane

The pane lists everything that came back to you with the pure `listInbox`, and the header's dot
counts that same list with `inboxAttention`, so the two never disagree. While a channel has
something for you, its heading carries a row of tabs that scrolls to keep the selected one in view.
The Inbox opens on the first tab with something in it, otherwise on Tasks, and a tab you pick or
work in holds:

- **Tasks:** always first, and the only tab when no channel needs you, so the strip hides then. Its
  composer runs a task or sends a session above every task and each automation's latest run while
  it waits or is unread. Waiting work comes first, then running, then the newest. Selecting an item
  links its pane beside the Inbox, which reads it, and the linked item stays listed until you move
  on. The composer stays mounted while other tabs show, so a draft keeps its files.
- **Channels** that need you or have unread messages, those that need you first, each by its avatar
  and dot, and the heading names the selected one. A channel's tab shows only the same
  `ChannelInbox` its sidebar hover card shows, answered in place. Selecting or working in it keeps
  it listed until it's done: once you're caught up and the composer has no text or files for three
  seconds, the tab lets go and the Inbox moves to the next with something in it.

## The webhook

`POST /api/v1/inbox` is a public contract that external clients write against. It accepts either:

- `application/json` with a non-empty `prompt` and optional `attachments`, each an image
  `{ mimeType, base64 }`.
- `multipart/form-data` with a `prompt` field, or `transcription` when `prompt` is absent, and any
  number of image files under `attachments`.

It answers `202` with `{ sessionId }` once the task is admitted, before the provider starts, and
`400` for an invalid request.
