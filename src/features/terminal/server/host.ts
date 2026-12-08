import { getProcessValue } from "@/shared/server/processState";
import { shutdown } from "@/shared/server/shutdown";
import { userEnvironment } from "@/shared/server/userEnvironment";
import { TerminalServer } from "thrush/core";

/**
 * The server's shells, each named by the ID its client chooses. A shell no socket shows lives until
 * it has written nothing for 5 minutes, Thrush's default, so returning to the tab resumes it.
 */
export const terminalHost = getProcessValue("terminal-host", () => {
  const server = new TerminalServer((terminal) => {
    // Thrush's environment names the terminal type and hooks the shell up to report its commands.
    const pty = Bun.spawn([terminal.shell], {
      env: { ...userEnvironment(), ...terminal.environment },
      terminal: {
        cols: terminal.columns,
        rows: terminal.rows,
        data: (_, bytes) => terminal.write(bytes),
      },
    });
    void pty.exited.then(() => terminal.close());

    // Closing Bun's PTY hangs up the shell.
    return pty.terminal!;
  });
  // Live shells would keep the server running, so they end as it shuts down. A disposed server
  // takes no new shells, so a Vite restart in development, which reruns startups, leaves it be.
  shutdown.signal.addEventListener("abort", () => void server.dispose(), { once: true });
  return server;
});
