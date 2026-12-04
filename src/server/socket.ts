import type { Hooks, Peer } from "crossws";
import { byFeature } from "@/shared/features";
import { shutdown } from "@/shared/server/shutdown";
import { isTrustedOrigin } from "./middleware/origin";

/** What a feature does with one open socket's messages, and when that socket closes. */
export type SocketConnection = {
  /** Each message as the socket library hands it over: text as a string, binary as bytes. */
  message(data: unknown): void;
  close(): void;
};

/** A feature's socket service: opens a connection on each socket, bound to what its URL names. */
export type SocketService = (request: Request, socket: Peer) => SocketConnection;

/** Each feature's `server/websocket.ts` serves `/socket?service=<feature folder>`,
 * loaded when its first connection arrives. */
const services = byFeature(
  import.meta.glob<SocketService>("../features/*/server/websocket.ts", { import: "default" }),
);

/** Binds a socket to its feature's service as it upgrades, for its complete lifetime. */
export async function socketHooks(request: Request): Promise<Partial<Hooks>> {
  const service = new URL(request.url).searchParams.get("service");
  if (service === null || !Object.hasOwn(services, service))
    return refuse(400, "Unknown WebSocket service.");

  // Upgrades are GETs, which the origin middleware passes, and any page may open a socket to any host.
  if (!isTrustedOrigin(request)) return refuse(403, "Cross-site sockets are refused.");

  const connect = await services[service]();
  let connection: SocketConnection | undefined;
  let unlisten = () => {};
  return {
    open(peer) {
      // Every socket closes as the server shuts down, so its client reconnects to the next one.
      const leave = () => peer.close(1001, "The server is shutting down.");
      if (shutdown.signal.aborted) return leave();
      shutdown.signal.addEventListener("abort", leave, { once: true });
      unlisten = () => shutdown.signal.removeEventListener("abort", leave);
      connection = connect(request, peer);
    },
    message: (_, message) => connection?.message(message.rawData),
    close() {
      unlisten();
      connection?.close();
    },
  };
}

/** Hooks that turn a socket away before it opens. */
function refuse(status: number, reason: string): Partial<Hooks> {
  return { upgrade: () => new Response(reason, { status }) };
}
