// Application composition for SDK session configuration. Features own their
// model-facing instructions and tools. This module declares which ones each
// Session type receives and resolves owner-specific Worker configuration.

import { appLifecycleTools, artifactAppTools, createAppStateTools } from "@apps/server/tools";
import { AUTOMATION_SESSION_INSTRUCTIONS, automationTools } from "@automations/server/tools";
import { channelTools, createChannelMembersTool } from "@channels/server/tools";
import { fileTools } from "@files/server/tools";
import { INBOX_SESSION_INSTRUCTIONS, inboxTools } from "@inbox/server/tools";
import type { SessionType } from "@sessions/model";
import { SESSION_HISTORY_DISCOVERY_INSTRUCTIONS } from "@sessions/server/instructions";
import {
  coordinationTools,
  HYPER_SESSION_INSTRUCTIONS,
  hyperLifecycleTools,
  lifecycleTools,
  modelTools,
  sessionHistoryTools,
  sessionLayoutTools,
  sessionTitleTools,
  STANDARD_SESSION_INSTRUCTIONS,
} from "@sessions/server/tools";
import type { Tool } from "@sessions/server/tools/definition";
import { workerTools } from "@workers/server/tools";
import { settingsTools } from "@workspace/server/tools";
import { screenTools } from "@screens/server/tools";
import { resolveSessionType } from "@/server/managedSessions";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SessionTool = Tool<any>;
/** Inbox Workers receive their own grants, so they are a role of their own here. */
type SessionRole = SessionType | "inbox";

const ROLE_INSTRUCTIONS: Record<SessionRole, string | undefined> = {
  standard: STANDARD_SESSION_INSTRUCTIONS,
  hyper: HYPER_SESSION_INSTRUCTIONS,
  automation: AUTOMATION_SESSION_INSTRUCTIONS,
  inbox: INBOX_SESSION_INSTRUCTIONS,
  worker: undefined,
};

/** Compose feature-owned tools, instructions, and configuration lifetime over the Session runtime. */
export async function getSessionConfiguration(sessionId: string) {
  const { sessionType, worker } = await resolveSessionType(sessionId);
  if (worker?.type === "channel") {
    const { getChannelAgentConfiguration } = await import("@channels/server/agent");
    const configuration = await getChannelAgentConfiguration(worker);
    return {
      ...configuration,
      sessionType,
      tools: [
        ...screenTools,
        ...artifactAppTools,
        ...appLifecycleTools,
        ...automationTools,
        ...createAppStateTools(),
        ...modelTools,
        ...configuration.tools,
      ],
      configurationKey: JSON.stringify([
        configuration.model,
        configuration.directory,
        configuration.additionalInstructions,
      ]),
    };
  }

  const role = worker?.type === "inbox" ? "inbox" : sessionType;
  const appId = worker?.type === "app" ? worker.appId : undefined;
  return {
    sessionType,
    configurationKey: undefined,
    tools: getSessionTools(role, appId),
    additionalInstructions: [ROLE_INSTRUCTIONS[role], SESSION_HISTORY_DISCOVERY_INSTRUCTIONS]
      .filter(Boolean)
      .join("\n\n"),
  };
}

/** Every role receives the ungated groups, and each gated group names the roles granted it. */
function getSessionTools(role: SessionRole, appId: string | undefined): SessionTool[] {
  const grant = (tools: readonly SessionTool[], ...roles: SessionRole[]) =>
    roles.includes(role) ? tools : [];
  return [
    ...sessionHistoryTools,
    ...grant(screenTools, "standard", "hyper"),
    ...modelTools,
    ...grant(hyperLifecycleTools, "hyper"),
    ...workerTools,
    ...lifecycleTools,
    ...grant(sessionTitleTools, "standard"),
    ...grant(sessionLayoutTools, "standard", "hyper"),
    ...grant(fileTools, "standard", "hyper"),
    ...artifactAppTools,
    ...appLifecycleTools,
    ...coordinationTools,
    ...automationTools,
    ...grant(channelTools, "standard", "hyper", "automation", "inbox"),
    ...grant([createChannelMembersTool], "standard", "hyper", "inbox"),
    ...createAppStateTools(appId),
    ...grant(settingsTools, "hyper", "automation"),
    ...grant(inboxTools, "inbox"),
  ];
}
