import { existsSync } from "node:fs";
import { stopProcess } from "@/shared/server/stopProcess";
import { screenRuntime } from "./runtime";

/** The backend's open pipes, and the agents' display, would keep running, so they close with the server. */
export default function startScreens() {
  const display = startAgentDisplay();
  return async () => {
    await screenRuntime.dispose();
    if (!display) return;
    delete process.env.DISPLAY;
    await stopProcess(display);
  };
}

/**
 * A Linux host with no display, such as a cloud VM, gets one for its agents: an Xvfb on the first
 * free number from :99, with no network listener. `DISPLAY` is set before any startup awaits, so
 * providers, terminals and everything else the server starts inherit it, and the browsers and
 * apps agents run headed show up in Screens.
 */
function startAgentDisplay() {
  const xvfb =
    process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY &&
    Bun.which("Xvfb");
  if (!xvfb) return;
  let number = 99;
  while (existsSync(`/tmp/.X${number}-lock`)) number++;
  process.env.DISPLAY = `:${number}`;
  return Bun.spawn([xvfb, `:${number}`, "-screen", "0", "1920x1080x24", "-nolisten", "tcp"], {
    stdio: ["ignore", "ignore", "ignore"],
  });
}
