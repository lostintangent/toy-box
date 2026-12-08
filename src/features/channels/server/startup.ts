import { getStateDatabase } from "@/server/database";
import { subscribeWorkspaceEvents } from "@workspace/server/events";
import { getSessionActivity } from "@sessions/server/state/activity";
import { listWorkers } from "@workers/server";
import { channelAgentMetadataSchema, CHANNEL_STATUS_TEXT_LIMIT } from "@channels/model";
import { truncateNotificationText } from "@channels/model/notificationText";
import { ChannelDatabase, type ChannelChange } from "./database";
import { endWakeCommand, publishChannelChange, wakeDueChannelAgents } from "./index";
import { startChannelPush } from "./push";
import { isWakeCommandRunning, stopWakeCommand, stopWakeCommands } from "./wakeCommands";

/** Working status belongs to an execution, and a failed run leaves its error until the agent's next
 *  run ends. Waiting survives an execution and can schedule a wake. */
export default async function startChannels(): Promise<VoidFunction> {
  const db = await getStateDatabase();
  const channels = new ChannelDatabase(db);
  const unsubscribe = subscribeWorkspaceEvents((event) => {
    // An ended run replaces its working status with its error, kept to one line, or clears both.
    if (event.type === "session.idle" || event.type === "session.unread") {
      const error = event.type === "session.unread" && event.error?.replace(/\s+/g, " ").trim();
      const text = error && truncateNotificationText(error, CHANNEL_STATUS_TEXT_LIMIT);
      void publishStatus(
        text
          ? channels.setAgentStatus(event.sessionId, { state: "error", text }, false)
          : channels.clearAgentStatus(event.sessionId, ["working", "error"]),
      );
    }
    if (event.type === "session.deleted") void stopWakeCommand(event.sessionId);
  });
  for (const worker of await listWorkers("channel")) {
    const status = getSessionActivity(worker.sessionId)?.status;
    // Executions end with the server, but a failed run's error stays until the agent runs again.
    if (status !== "running" && status !== "waiting")
      await publishStatus(channels.clearAgentStatus(worker.sessionId, ["working"]));
    // A recorded wake command was stopped with its server, unless a dev reload kept it running.
    const { wakeCommand } = channelAgentMetadataSchema.parse(worker.metadata);
    if (wakeCommand && !isWakeCommandRunning(worker.sessionId))
      void endWakeCommand(channels, worker.sessionId, null);
  }
  const timer = setInterval(() => void wakeDueChannelAgents(), 60_000);
  timer.unref?.();
  const stopPush = startChannelPush();
  return () => {
    stopPush();
    unsubscribe();
    clearInterval(timer);
    return stopWakeCommands();
  };

  /** Callers start the write synchronously, so a subsequent turn's status write follows it. */
  function publishStatus(change: Promise<ChannelChange | null>) {
    return change
      .then((change) => {
        if (change) publishChannelChange(change);
      })
      .catch((error: unknown) => console.error("Failed to settle Channel agent status:", error));
  }
}
