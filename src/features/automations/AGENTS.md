# Automations

An automation turns a prompt into recurring work that runs without an open browser and stays
observable as an ordinary session. Automations owns the durable definition and its schedule, and
reuses the session runtime for everything a run does, so a scheduled run behaves exactly like a
manual one and like any other session work.

Automations owns the `automations` table, the scheduler, the catalog, the panel, dialog, and
commands, and the agent tools and role instructions in `server/tools.ts`.
[Sessions](../sessions/AGENTS.md) owns execution, transcripts, and managed-session teardown, and
indexes automation ownership from `automation.upserted` and `automation.deleted`.
[`managedSessions.ts`](../../server/managedSessions.ts) recognizes an automation's session through
`getAutomation` and projects ownership from `listAutomations`.
[`sessionConfiguration.ts`](../../server/sessionConfiguration.ts) gives every session the
automation tools, and automation sessions their instructions. Workspace mounts the panel in the
sidebar and offers the commands and dialog in the palette, and [Inbox](../inbox/AGENTS.md) lists a
run while it waits or is unread. Cron parsing and next-occurrence math
live in [`src/shared/cron.ts`](../../shared/cron.ts), which Channel routines share, so this feature
owns only the dialog's schedule-editing model.

## How a run unfolds

1. **Define.** Creating or updating an automation validates its cron and stores its next
   occurrence. Its UUID is also the public ID of the session it manages.
2. **Claim.** Every 30 seconds the scheduler claims due automations, advancing each one's
   `nextRunAt` and publishing it before dispatch.
3. **Start.** A claim and a manual Run both call `runAutomation`, which returns `started: false`
   for an automation that's already starting or running. Otherwise `recreateSession` replaces the
   previous idle conversation with a fresh one under the same ID, created from the saved prompt,
   model, directory, and title.
4. **Run and release.** The session runtime owns the run and publishes its status. On completion,
   Automations releases the idle provider connection, and the transcript stays for inspection and
   follow-up.
5. **Delete.** Deleting an automation deletes its session, then its definition.

## Policies

- **One identity.** One ID names the definition, its session, and its client status at every
  layer, and there is no run ID. Membership comes from the definition, never from the ID's
  spelling.
- **A clean transcript per run.** Every run recreates the session. The identity is never published
  as deleted, so open panes follow the replacement.
- **Missed intervals collapse.** A claim schedules the next occurrence from now, so a server that
  was down runs each automation once instead of catching up.
- **No overlap.** A run is refused, never queued, while the previous one is still going, so a slow
  run skips the occurrences it overlaps.
- **Session status wins.** Automation events carry only definition and schedule metadata. Running,
  idle, and unread come from Session activity, even if automation metadata fails to persist.
- **Hidden with their provider.** The panel, the palette, and the Inbox list only automations whose
  provider isn't disabled, the same rule that hides sessions.
