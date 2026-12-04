# Toy Box CLI

The CLI is one Bun binary holding the browser app and the Nitro server that renders and serves it.
Launched in any working directory, it runs one server process, with nothing to install and no
services to wire up. The launcher (`index.ts`) only configures the process, loads Nitro, and
relaunches it. Nitro owns application startup and shutdown through `src/server/plugins/startup.ts`.
Outside this folder, Workspace's `restartServer` calls the launcher's relaunch, Apps' standalone
compiler reads the embedded type library, [Screens](../features/screens/AGENTS.md) owns its native
backend's packaging and permissions, and Terminal and Screens serve sockets through the gateway.

## Building the binary

The build fans out, then collapses. `bun run build` has Vite compile the app into browser and
server builds, with TanStack Start deciding what belongs to each, and Nitro's `bun` preset turns the
server into one runnable entry. `bun run build:cli` then has `Bun.build()` follow the launcher's
import of that entry and pack it with the browser assets, the app type library, Screens' backend on
macOS and Linux, and the Bun runtime into one `toy-box` file. The binary reads nothing from `.output` or
`node_modules` on disk. Each platform's binary ships alone in its own npm package, such as
`@lostintangent/toy-box-linux-x64`, renamed only after the build so the binary still updates the
main package by name. The main package, `@lostintangent/toy-box`, lists them all as optional
dependencies, so a package manager installs only its platform's, and its `toy-box` command
(`toy-box.sh`) execs whichever one it finds in place. A new platform extends only the build matrix.

## Socket gateway

`src/server/socket.ts` hands each `/socket?service=<feature>` connection to its feature's
`SocketService`, loaded as the socket upgrades. A service is one function: given the upgrade
request and the open socket, it returns the `SocketConnection` that takes the socket's messages and
its close. So each feature owns only its protocol, and the gateway owns crossws's hooks: it refuses
unknown services and cross-site browsers, and closes every socket with 1001 at shutdown. Nitro
serves it in production. In development, `socketDevelopment.ts` serves it from a Bun listener in
Vite's process, so RPCs and sockets share the same feature runtimes.

## Cross-site requests

With no authentication, the origin check is what keeps a site open in the owner's browser from
using Toy Box. Any page may POST a form or open a WebSocket to any host, so it could start agents or
drive a terminal, and a page could rebind its own name's DNS to this machine and read Toy Box as its
own origin. So `middleware/origin.ts` requires a trusted host on every request and a trusted origin
on every write. The gateway applies both to upgrades, which are GETs and, in development, never pass
Nitro's middleware. TanStack Start's CSRF check still guards server functions as well.

## Shutdown

In production, Ctrl+C or SIGTERM unfolds in four steps:

1. srvx stops accepting connections.
2. Nitro's `shutdown` hooks abort the process-wide `shutdown` signal, which ends every open stream
   and closes every gateway socket with 1001, so clients reconnect to whichever server answers next.
3. srvx waits up to 5 seconds for requests in flight. A second Ctrl+C skips the wait.
4. Nitro's `close` hooks release long-lived resources, such as provider processes, PTYs and the
   Screens backend, so the process can exit.

In development, Nitro closes Vite and then runs the `close` hooks. That takes 5 seconds, because
Nitro waits for a shutdown reply its in-process runner never sends. It also runs them whenever Vite
restarts, which any edit to `vite.config.ts` or a file it imports causes, so a process-wide runtime
must start again on its next use.

## Restart

A restart is that shutdown ending in an exec of the installed release instead of an exit
(`restartServer` in [`installation.ts`](../features/workspace/server/installation.ts)). Its deadline
relaunches anyway when a cleanup hangs, so no feature bounds its cleanup for restart's sake. A
cleanup that signals a child waits for it through
[`stopProcess`](../shared/server/stopProcess.ts), since a child still running at the exec becomes a
zombie the new image never reaps. Claude's SDK exposes nothing to wait on, so a restart can leave
one zombie per loaded Claude session until the server exits.

## Invariants

- Build the web app before compiling the launcher, because the binary embeds `.output`.
- Keep native addons (compiled `.node` binaries) off the production runtime path. The binary ships
  no `node_modules`, so one loaded at runtime works in development and fails in the binary. The
  exception is Tailwind's oxide scanner, which app styles load at runtime: the binary embeds the
  addon `bun install` fetched, so it runs only on the platform that built it.
- Keep Nitro's `output.publicDir` and the binary's embedded assets aligned at
  `.output/server/public`, and `serveStatic` enabled in production.
- Production clients accept gzip or Brotli, since public assets Nitro compressed both ways ship only
  compressed.
- Keep feature sockets on Nitro's origin.
- Keep every GET free of side effects. Every request needs a trusted host, but only writes need a
  trusted origin.
