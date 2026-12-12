# Terminal

Terminal lets a shell survive refreshes and short disconnects without losing its PTY or corrupting
its scrollback. A shell is named by the `id` its client puts in the socket's URL, and it replays
what its screen shows rather than domain events, so it stays separate from agent sessions. The web
client names each tab's shell with the tab's client ID.

[Thrush](https://github.com/lostintangent/thrush) runs both halves, with the same emulator the Mac
and iPhone apps draw with. In the browser, its `TerminalView` shows a `TerminalClient`, which opens
the socket at the grid that fits the view and resumes after a drop. On the server, its
`TerminalServer` keeps each shell's screen and speaks the
[protocol](https://github.com/lostintangent/thrush/blob/main/docs/protocol.md). Thrush owns the
protocol and its replay, so this feature owns only Toy Box's policy around them.

Workspace owns whether the terminal is visible and where it's placed: its layouts mount
`TerminalShell`, which lazy-loads `Terminal`, the only module that loads Thrush. The
[socket gateway](../../cli/AGENTS.md#socket-gateway) hands `/socket?service=terminal` to Terminal.

## Server

`server/host.ts` holds the one `TerminalServer` and its policy:

- Each shell runs in the server's directory with `userEnvironment()` and Thrush's environment, which
  sets a truecolor `xterm-256color` terminal and hooks zsh and bash up to mark their prompts and
  commands. The marks give the view its command jumps and keep a zsh prompt whole through a resize.
  Other shells, such as fish, get only the terminal type.
- `server/startup.ts` keeps the server's `shell` on the user's shell setting, or else `$SHELL`, so
  a changed setting starts with the next new shell, and Thrush picks that shell's hooks.
- A shell no socket shows lives until it has written nothing for Thrush's default 5 minutes, so
  returning to the tab resumes it, even one left building or serving.
- Ending a shell, through Close, the idle timeout or shutdown, closes its PTY, which hangs it up.
  The server ends its shells on the production shutdown signal rather than Nitro's `close`, which
  development also runs on every Vite restart, since a disposed server takes no new shells.

## Client

`client/Terminal.tsx` is the pane. Each mount opens a client on the tab's ID and a view in the
pane, and unmounting disposes the view, which lets go of the socket while the server keeps the
shell. So a refresh, a layout switch or reopening the pane resumes the same shell. The pane closes
when its shell ends, by itself or through Close.

`client/TerminalShell.tsx` frames the pane with Close and the phone's quick keys, and shows a
skeleton until the pane loads on the client. It holds the pane's view, so Close ends its client and
the quick keys reach it, and Thrush's report that the shell ended closes the pane through the
shell's `onClose`. The quick keys replace Thrush's key row, and the view encodes them as the program
asked.

The view takes Thrush's light or dark theme on the panel's background, with the workspace accent as
its cursor, and follows both as they change.
