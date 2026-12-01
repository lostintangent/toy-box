# Toy Box Browser Extension

The extension hands a webpage to Toy Box's Inbox as a background task, so the user can delegate
research, a summary, or a check against local projects and keep browsing. Every task carries the
page URL and the user's instructions, plus the selected text and a visible-viewport screenshot when
they're available. Each path submits one task to the
[Inbox webhook](../src/features/inbox/AGENTS.md#the-webhook) and never observes or controls the
session afterward. The [README](README.md) covers installing it and which browsers it supports.

The toolbar, the keyboard shortcut, and the context menu's custom prompt open the popup, while the
menu's quick actions submit straight from the background and report on the action badge. Both paths
converge on `inbox.js`, which alone builds the prompt, encodes the screenshot, and sends the
request, asking `settings.js` for the endpoint at dispatch. `settings.js` owns the server URL and
its optional host permission, and only the options page changes it.

## Policies

- **No build step.** The extension is plain HTML, CSS, JavaScript modules, and the native
  `browser.*` namespace, with no framework or polyfill, while the UI stays this small. Chromium
  exposes `browser.*` from version 148, which the manifest enforces. The extension has no DevTools
  page, the one Chrome exception that would disable the namespace.
- **One background module, two runtimes.** The manifest declares both `service_worker` and
  `scripts`. Chromium ignores `scripts` and runs a disposable service worker, while Firefox and
  Safari run the same module as a background script. Keep `background.js` valid in both, keep both
  paths in sync when files move, and never let durable behavior depend on module globals or timers.
- **Declared data.** The Gecko manifest block declares `browsingActivity` and `websiteContent`.
  Keep those aligned with what a submission sends to the user's Toy Box server.
- **Explicit, narrow access.** Page context is sent only after a toolbar, shortcut, or menu action,
  through `activeTab`, with no content scripts or persistent access to pages. Only a custom
  server's host is requested, as an optional permission.
- **Extension origin only.** Requests go from the popup or background, never from an injected
  script. Toy Box trusts an extension's origin, but an injected script's request carries the
  page's, which it refuses.
- **Accessible popup.** Its states stay explicit and keyboard-accessible, and it follows light,
  dark, forced-color, and reduced-motion preferences.

## Verifying a change

Reload the unpacked `browser` directory from the browser's extension manager. Manifest and
background changes need that fresh reload, not just reopening the popup. Then check the toolbar
popup, the shortcut, the custom-prompt menu item and both quick actions, removing the selection and
the screenshot, closing on success, and failure feedback.
