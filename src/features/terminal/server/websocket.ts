import type { SocketService } from "@/server/socket";
import { terminalHost } from "./host";

export default ((request, socket) =>
  terminalHost.attach(socket, request.url)) satisfies SocketService;
