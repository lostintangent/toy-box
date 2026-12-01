# Terminal

Terminal lets a shell survive refreshes and short disconnects without losing its PTY or corrupting
its scrollback. It is deliberately not a session: a terminal belongs to one tab's `clientId`,
accepts one current socket, and replays what its screen shows rather than domain events, so terminal
replay and session-event replay stay separate protocols with separate state machines.

Terminal owns the PTY, its replay, and the xterm client. Workspace owns only whether the terminal is
visible and where its shell is placed: its route lazy-loads `Terminal`, and its layouts mount
`TerminalShell`. Both keep xterm behind dynamic imports, so opening Toy Box doesn't load the
terminal bundle. The [socket gateway](../../cli/AGENTS.md#socket-gateway) admits each socket and
hands `/socket?service=terminal` to Terminal.

## Protocol

One socket carries two planes. Binary messages are raw stdin and stdout, with no envelope on the hot
path, and JSON messages carry lifecycle. `ready` with `resumed` says a replay follows, whether the
socket attached to a running shell or caught up after falling behind, and without it the shell is
new. A socket falls behind when its unsent output fills, and skips live output until its buffer
empties, so a slow tab sees a fresh screen rather than a gap. `exit` follows the shell's last
screen, even on a socket that is behind, and the server then closes with 1000. Bun drops a socket
that reads nothing for 4 to 8 seconds after that close, so such a reader misses `exit` and
reconnects into a new shell. Close code 4000 means another tab took the PTY, and the client stops
reconnecting until its user types.

Every resize gets an answer, a `resize` carrying the size the server's terminal took, at its place
in the output and even on a socket that is behind, so a replay is at the size of the answer before
it. A client resizes its terminal when the answer arrives, not when it asks, so output already in
flight lays out at the size the shell wrote it, as Thrush's
[protocol](https://github.com/lostintangent/thrush/blob/main/docs/protocol.md#resize) describes. A
socket's URL names the size its `ready` and replay are drawn at, so that size needs no answer. The
web client sends a `resize` only when its size differs from the last one the socket named, after
any replay lands. Every `ready` clears xterm, just before the replay or at once for a new shell,
which also drops keys held for the old one. A reconnect's replay takes the URL's size, and an
in-band resync keeps xterm's grid.

## Lifecycle

A disconnect is not a close. It starts a 30-minute idle timeout, which output from the shell
restarts, so returning to the tab resumes the same shell, even one left building or serving. Only an
explicit `close`, the idle timeout, the shell exiting, room for a new shell, or server shutdown
releases the PTY, and shutdown waits for the shells to exit. A quiet shell that is still attached
lives on, since Bun's socket pings detach a client that vanished and start its timeout. The server
runs at most ten shells, so a new one closes the detached shell idle longest, and is refused only
when all ten are attached.

## Replay

Each shell's screen lives in a [Thrush](https://github.com/lostintangent/thrush) terminal, its
emulator built for WebAssembly, which follows the shell's output whether or not a socket shows it. A
resuming socket receives its replay after `ready`, then live output. Thrush owns the replay's
fidelity, including a sequence or character the output left unfinished, and its
[protocol](https://github.com/lostintangent/thrush/blob/main/docs/protocol.md#replay) lists what a
replay can't restore, such as a copy a program made while no socket showed it.

A browser that receives a shell's query, such as a cursor position request, answers it. When none
does, because the tab is detached or behind, Thrush answers instead, and answers a color query with
its own palette rather than the browser's theme. Only a query sent to a socket that closes before its
browser reads it goes unanswered.

Every terminal shares one WebAssembly heap, which stays at its high-water mark until the server
restarts. The protocol clamps sizes to Thrush's 2–2,048 columns and 1–2,048 rows, so ten shells at
the largest size stay well inside the heap's 4 GiB, which would end every shell if they outgrew it.

Replay assumes Thrush and the browser's xterm emulate alike. Keep every `@xterm` package on builds
of the same xterm.js commit, pinned exactly, since beta numbers differ per package. When you bump
`@xterm/xterm` or change `client/emulator.json`, install `@xterm/headless` from that commit and our
`@xterm/addon-unicode11` into a temporary directory. Then, in a Thrush checkout with a release build
of `ThrushConformance`, run `bun install --cwd Fixtures/reference --frozen-lockfile` and
`bun Fixtures/reference/conformance/replays.mjs --thrush <ThrushConformance> --reference <directory> --options <emulator.json>`.
It should report only that xterm 6.1 swaps kitty keyboard flags on a redundant `CSI ? 1049 l` in two
Codex captures, which is harmless.
