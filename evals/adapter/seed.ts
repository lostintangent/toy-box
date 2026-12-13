// Seeds a channel's artifacts, history and tasks through the arm's own ChannelDatabase, imported by
// path so its aliases resolve inside that tree. It follows today's ChannelDatabase API, so a ref
// older than that API can't be seeded.
// Usage, with HOME set to the run's home:
//   bun seed.ts <tree> <channel id> <work folder> <setup JSON>
import { join } from "node:path";
import type { ChannelSetup, SeedTask } from ".";

const [tree, channelId, work, json] = process.argv.slice(2) as [string, string, string, string];
const { artifacts, history = [], tasks }: ChannelSetup = JSON.parse(json);
const { getStateDatabase } = await import(join(tree, "src/server/database.ts"));
const { ChannelDatabase } = await import(join(tree, "src/features/channels/server/database.ts"));
const { machineFile, workspaceFileId } = await import(
  join(tree, "src/features/files/model/index.ts")
);
const { readSession } = await import(join(tree, "src/features/sessions/server/state/sessions.ts"));

const db: Bun.SQL = await getStateDatabase();
await db`PRAGMA busy_timeout = 5000`;
const channels = new ChannelDatabase(db);

// The server writes without a busy timeout, so a write beside the lead's or a member's start would
// fail it. Recording a session's provider is its start's last write.
const members: { id: string }[] = await channels.listMembers(channelId);
for (const id of [channelId, ...members.map((member) => member.id)]) {
  for (let attempt = 0; !(await readSession(id))?.provider; attempt++) {
    if (attempt === 1_200) throw new Error(`Session ${id} didn't start within two minutes`);
    await Bun.sleep(100);
  }
}
const shared: Record<string, string> = {};
for (const [key, { path, title }] of Object.entries(artifacts)) {
  const file = machineFile(join(work, path));
  await channels.shareArtifact({
    channelId,
    file,
    title,
    actor: { type: "agent", agentId: channelId },
  });
  shared[key] = workspaceFileId(file);
}
// Read by the lead up to the last message, as a lead that lived it would have, though its
// transcript doesn't hold it. The tasks come after, so a lead whose first read holds them all read
// with its cursor already here.
let [seen, last] = [0, 0];
for (const { from, ...message } of history) {
  const sender =
    from === "user" ? { type: "user" as const } : { type: "agent" as const, agentId: channelId };
  seen = last;
  ({ sequence: last } = (
    await channels.appendMessage({ id: crypto.randomUUID(), channelId, sender, ...message })
  ).message);
}
if (seen) await channels.markAgentSeen(channelId, seen);
const task = ({ artifact, children, owner, ...seed }: SeedTask): object => ({
  ...seed,
  ...(artifact && { artifactId: shared[artifact] }),
  ...(owner ? { owner: "@user" } : seed.status !== "pending" && { owner: channelId }),
  ...(children && { children: children.map(task) }),
});
await channels.editTasks(channelId, {
  operations: tasks.map((seed) => ({ type: "add", task: task(seed) })),
});
await db.close();
