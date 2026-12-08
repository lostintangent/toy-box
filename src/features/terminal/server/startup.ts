import { subscribeWorkspaceEvents } from "@workspace/server/events";
import { getSettings } from "@workspace/server/state/settings";
import { terminalHost } from "./host";

/** New shells start the user's shell setting, or else `$SHELL`. */
export default async function startTerminal() {
  const follow = (setting: string) => {
    terminalHost.shell = setting.trim() || process.env.SHELL || "bash";
  };
  follow((await getSettings()).terminalShell);
  return subscribeWorkspaceEvents((event) => {
    if (event.type === "settings.changed") follow(event.settings.terminalShell);
  });
}
