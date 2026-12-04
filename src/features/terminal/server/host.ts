import { getSettings } from "@workspace/server/state/settings";
import { getProcessValue } from "@/shared/server/processState";
import { userEnvironment } from "@/shared/server/userEnvironment";
import { TerminalHost } from "thrush/core";

/**
 * The server's shells, each named by the ID its client chooses. A shell no socket shows lives until
 * it has written nothing for 5 minutes, Thrush's default, so returning to the tab resumes it.
 */
export const terminalHost = getProcessValue(
  "terminal-host",
  () =>
    new TerminalHost(async (terminal) => {
      const shell = (await getSettings()).terminalShell.trim() || process.env.SHELL || "bash";
      const pty = Bun.spawn([shell], {
        env: { ...userEnvironment(), TERM: "xterm-256color", COLORTERM: "truecolor" },
        terminal: {
          cols: terminal.columns,
          rows: terminal.rows,
          data: (_, bytes) => terminal.write(bytes),
        },
      });
      void pty.exited.then(() => terminal.close());

      // Closing Bun's PTY hangs up the shell.
      return pty.terminal!;
    }),
);
