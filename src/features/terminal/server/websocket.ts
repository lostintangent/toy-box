import { getSettings } from "@workspace/server/state/settings";
import { refuse, type SocketService } from "@/server/socket";
import {
  terminalAttachSchema,
  terminalClientMessageSchema,
  type TerminalClientMessage,
} from "../model/protocol";
import { terminalRuntime } from "./runtime";

export default (async (request) => {
  const { success, data } = terminalAttachSchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!success)
    return refuse(
      400,
      "A terminal connection requires the following parameters: id, cols, and rows.",
    );

  const shell = (await getSettings()).terminalShell.trim() || undefined;
  let pty: ReturnType<typeof terminalRuntime.attach>;
  return {
    open: (peer) => {
      pty = terminalRuntime.attach(peer, data.id, data.cols, data.rows, shell);
    },

    message(_, message) {
      // Binary messages are raw bytes for the PTY
      if (typeof message.rawData !== "string") return pty?.write(message.uint8Array());

      // Parse the control message and then dispatch it to the runtime.
      let control: TerminalClientMessage;
      try {
        control = terminalClientMessageSchema.parse(message.json());
      } catch {
        return console.error("[terminal] Invalid client message");
      }

      switch (control.type) {
        case "exit":
          return pty?.exit();
        case "resize":
          return pty?.resize(control.cols, control.rows);
      }
    },

    drain: () => pty?.drain(),
    close: () => pty?.detach(),
    error: (_, error) => console.error("[terminal] WebSocket error:", error),
  };
}) satisfies SocketService;
