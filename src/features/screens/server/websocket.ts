import type { SocketService } from "@/server/socket";
import { frameSizeSchema } from "../model";
import { screenClientMessageSchema, type ScreenServerMessage } from "../model/protocol";
import { screenRuntime } from "./runtime";

/** Each socket views the screen named in its URL, for as long as it stays open. */
export default ((request, socket) => {
  const params = new URL(request.url).searchParams;
  const screenId = params.get("screen") ?? "";
  const size = { width: Number(params.get("width")), height: Number(params.get("height")) };
  screenRuntime.attach(screenId, socket, frameSizeSchema.safeParse(size).data);

  return {
    async message(data) {
      try {
        const command = screenClientMessageSchema.parse(JSON.parse(String(data)));
        switch (command.type) {
          case "ack":
            return screenRuntime.acknowledge(screenId, socket.id, command.sequence);
          case "resize":
            return screenRuntime.resize(screenId, socket.id, command.size);
          case "take-control":
            return await screenRuntime.takeControl(screenId, socket.id);
          case "release-control":
            return await screenRuntime.releaseControl(screenId, socket.id);
          case "input":
            return await screenRuntime.input(screenId, socket.id, command.actions);
        }
      } catch (error) {
        const refusal: ScreenServerMessage = {
          type: "error",
          message: error instanceof Error ? error.message : String(error),
        };
        socket.send(JSON.stringify(refusal));
      }
    },
    close: () => screenRuntime.detach(screenId, socket.id),
  };
}) satisfies SocketService;
