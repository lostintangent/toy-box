import type { SocketService } from "@/server/socket";
import { frameSizeSchema } from "../model";
import { screenClientMessageSchema, type ScreenServerMessage } from "../model/protocol";
import { screenRuntime } from "./runtime";

/** Each socket views the screen named in its URL, for as long as it stays open. */
export default ((request, socket) => {
  const params = new URL(request.url).searchParams;
  const screenId = params.get("screen") ?? "";
  const size = { width: Number(params.get("width")), height: Number(params.get("height")) };
  const viewer = screenRuntime.attach(screenId, socket, frameSizeSchema.safeParse(size).data);

  return {
    async message(data) {
      try {
        const command = screenClientMessageSchema.parse(JSON.parse(String(data)));
        switch (command.type) {
          case "ack":
            return viewer.acknowledge(command.sequence);
          case "resize":
            return viewer.resize(command.size);
          case "take-control":
            return await viewer.takeControl();
          case "release-control":
            return await viewer.releaseControl();
          case "input":
            return await viewer.input(command.actions);
        }
      } catch (error) {
        const refusal: ScreenServerMessage = {
          type: "error",
          message: error instanceof Error ? error.message : String(error),
        };
        socket.send(JSON.stringify(refusal));
      }
    },
    close: () => viewer.detach(),
  };
}) satisfies SocketService;
