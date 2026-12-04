# Terminal

Terminal lets a shell survive refreshes and short disconnects without losing its PTY or corrupting
its scrollback. A terminal session is named by the `id` its client puts in the socket's URL, and it
replays what its screen shows rather than domain events, so it stays separate from agent sessions.
The web client names each tab's terminal session with the tab's client ID.

[Thrush](https://github.com/lostintangent/thrush) runs both halves, with the same emulator the Mac
and iPhone apps draw with. In the browser, its `TerminalView` draws a `TerminalSession`, which opens
the socket at the grid that fits the view and resumes after a drop. On the server, its
`TerminalHost` keeps each shell's screen and speaks the
[protocol](https://github.com/lostintangent/thrush/blob/main/docs/protocol.md). Thrush owns the
protocol and its replay, so this feature owns only Toy Box's policy around them.

Workspace owns whether the terminal is visible and where it's placed: its route lazy-loads
`Terminal`, the only module that loads Thrush, and its layouts mount `TerminalShell` around it. The
[socket gateway](../../cli/AGENTS.md#socket-gateway) hands `/socket?service=terminal` to Terminal.

## Server

`server/host.ts` holds the one `TerminalHost` and its policy:

- Each shell is the user's shell setting or `$SHELL`, in the server's directory, with
  `userEnvironment()` and a truecolor `xterm-256color` terminal.
- A shell no socket shows lives until it has written nothing for Thrush's default 5 minutes, so
  returning to the tab resumes it, even one left building or serving.
- Ending a shell, through Close, the idle timeout or shutdown, closes its PTY, which hangs it up.

## Client

`client/Terminal.tsx` is the pane. Each mount opens a session on the tab's ID and a view in the
pane, and unmounting disposes the view, which lets go of the socket while the server keeps the
shell. So a refresh, a layout switch or reopening the pane resumes the same shell. The pane closes
when its shell ends, by itself or through Close.

`client/TerminalShell.tsx` frames the pane with Close and the phone's quick keys. Through
`TerminalContext`, the shell reaches the pane's view and session, and the pane closes through the
shell's `onClose`. The quick keys replace Thrush's key row, and the view encodes them as the program
asked.

The view takes Thrush's light or dark theme on the panel's background, with the workspace accent as
its cursor, and follows both as they change.
