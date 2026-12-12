# Screens

Screens lets people view and control the host's displays and windows. A display shows everything on
it, including the desktop and menu bar, and a window shows only itself. Dialogs, panels, and
popovers are separate windows while they're open, not views scoped to their app.

A screen belongs to the host, not to a session or Channel. Viewing one never launches, quits, or
owns its app, so closing a pane leaves the app running. Nothing shares, stops, or owns a screen, a
preview holds only its ID, and frames, thumbnails, and input never enter history or SQLite.

Native code owns capture, geometry, JPEG encoding, and OS input. The runtime owns captures,
delivery, and control. Viewers, in the browser or a native app, paint frames and acknowledge each
one once it's drawn. Other subsystems reach Screens through:

- **Agents**, which get `list_screens` from `src/server/sessionConfiguration.ts` and present a
  screen with `set_session_preview`, or with the channel preview as lead. Sessions'
  `WorkspacePreview`, which Channels reuses, shows that preview with `ScreenPreview` and opens it
  with `createScreenPane`. Agents only find and show screens. Automation belongs to provider
  computer-use tools and playwright-cli.
- **Workspace**, whose Browse command opens `ScreenBrowserDialog`.
- **The CLI build**, which embeds the backend on macOS and Linux. The binary extracts its copy once
  per version, and on any other platform Screens refuses with its requirement.
- **Startup**, which on a Linux host with no display starts an Xvfb for agents and sets `DISPLAY`,
  so the browsers and apps they run headed show up as screens.
- **Native apps**, which list screens and fetch thumbnails from `/api/v1/screens`, then view and
  control them over the same socket as the browser.

## Lifecycle

Screens costs nothing until someone uses it. Each lifetime lives inside the one before it:

- The **runtime** is a process value that survives development reloads and holds nothing on its own.
- The **backend** is the one native process that lists, captures, and sends input: Swift on macOS
  (`backends/macos/`) and Rust over X11 on Linux (`backends/linux/`), answering the same commands. It
  starts on first use, stays idle between uses, and closes with the server. When it fails, its
  captures end and the next use starts another.
- A **capture** is one stream for one screen, shared by everyone viewing it. Its first viewer opens
  it and its last viewer stops it, and it ends early when its display or window goes away.
- A **viewer** is one socket held by one visible canvas, either a pane or a hover preview. Hiding
  the pane or backgrounding the page closes it, and a dropped viewer reconnects unless its screen
  ended.

The screen browser never opens a capture. Each time it opens, every card loads a fresh thumbnail,
and the server caches nothing. macOS pauses capture while the host is locked and resumes it on
unlock.

On Linux, every local X display is listed, each on its own connection, so one going away ends only
its own captures. X Damage says what changed, and only that is read back, resized, and compared.
An XWayland server, such as WSLg's, lists its windows but no display, since its root draws nothing.
Without a window manager's `_NET_CLIENT_LIST`, as under WSLg, each app's window is the one marked
`WM_STATE`, inside the frame a window manager wrapped it in. WSLg's window manager ignores requests to
activate a window and undoes focus that X clients set, so control there likely works only on the
window already active in Windows. WSLg itself hasn't been verified on a Windows machine yet.

## Control

One viewer at a time controls the host, and no key or button stays held after control ends: blur,
disconnect, a paused capture, release, and the backend exiting all let go. A handoff tells only the
viewers it moves between. Taking control raises the
exact window, and its input stops once the window's app loses focus. This is trusted-owner access to
the host, not a sandbox.

macOS grants Screen Recording, for listing, thumbnails, and capture, and Accessibility, for raising
windows and sending input, to the app that launches Toy Box, such as Terminal or Conduit. X11 asks
for nothing: any client of a display can capture it and send it input through XTest. Physical keys
assume the evdev keycodes Xorg, Xvfb and XWayland use, and text the keymap lacks borrows spare
keycodes until the next text or release, then tells the focused app to reread the keymap, since
XKB clients such as Chromium get no notice of a core remap. Chromium reads a keysym as one 16-bit character, so it can't
receive emoji or other characters outside the Basic Multilingual Plane as typed text on X11.

## Changing it safely

- A region always applies to the latest full frame, never to another region, so a viewer that skips
  frames never shows stale pixels. The backend, the runtime, and every viewer, browser or native,
  rely on it. Change `model/` together with toy-box-apple.
- Runtime and backend changes take effect only after a server restart.
- macOS's capture service tells clients apart by executable path, so a second server from the same
  checkout interrupts the first one's streams.
- Prove delivery and change-detection changes with `bench/browser.ts` and
  `bun test src/features/screens/backends`. On macOS that runs the Swift backend's `--verify`, and
  on Linux the Rust backend's `cargo test`, both checking the same cases against a per-pixel
  oracle, plus `linux/x11.test.ts` against Xvfb when it's installed. Building the Rust backend
  needs cargo, cmake, and nasm on x64.
- The bench runs only on demand, when a change touches Screens, and fails when a budget does. On
  Linux it drives a headed Chromium through `playwright-cli` on Xvfb:
  `npm i -g @playwright/cli`, `playwright-cli install-browser --with-deps chromium`, then
  `xvfb-run -a -s "-screen 0 1920x1080x24" bun run src/features/screens/bench/browser.ts`.
