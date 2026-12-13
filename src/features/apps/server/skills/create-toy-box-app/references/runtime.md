# Toy Box App Runtime

The app runtime compiles and mounts either a session-scoped `.toy` artifact or an
installed `app.tsx`. Both must default-export a React component and receive the
same deliberately small set of libraries, Toy Box design system, and portable
app SDK.

App code runs in the browser and may use standard Web APIs, including `fetch`,
subject to ordinary browser security such as CORS. Use the SDK for Toy Box-owned
capabilities.

## Available Libraries

App modules may import from:

- `react` for component rendering, mount-local interaction state, and effects
  around external resources.

<!-- TODO: Remove the alias requirement below when Bun's built-in React Compiler
preserves lowercase JSX member expressions such as `<m.div>` instead of lowering
them to intrinsic elements. -->

- `motion/react-m` for shared LazyMotion-backed elements. Bind the lowercase exports
  you render to capitalized module-scope component names:
  ```tsx
  import * as m from "motion/react-m";

  const MotionDiv = m.div;

  <MotionDiv layout />;
  ```
  Do not render `<m.div>` directly: React Compiler can treat a lowercase JSX member
  path as an intrinsic element. The host supplies `domMax` features and honors the
  user's reduced-motion preference.
- `zod` for app-local parsing when a surface consumes untrusted text or external data.
- `@toy-box/sdk` for the design-system components and SDK hooks described below.
- `lucide-react` for `Archive`, `ArrowLeft`, `ArrowRight`, `Bot`, `Check`,
  `ChevronDown`, `ChevronLeft`, `ChevronRight`, `Circle`, `CircleDot`, `Clock`,
  `Feather`, `File`, `FolderOpen`, `GripVertical`, `Kanban`, `Loader2`,
  `MessageSquare`, `MoreHorizontal`, `PanelTop`, `Pencil`, `Plus`, `Regex`,
  `Search`, `Settings`, `Sparkles`, `Trash2`, and `X`. The same names are valid
  installed-app manifest icons.

Tailwind requires no import. Static utility classes in the TSX are compiled and
scoped to the app. Artifact validation and installed-app registration report
unsupported imports and TypeScript errors with source-positioned diagnostics.

## Design System

### Theme and Tailwind

Apps inherit Toy Box's colors, typography, and light or dark appearance. Prefer
the existing semantic Tailwind color utilities and provided components so the
app follows the active theme automatically. Use static Tailwind utility classes
in the app source. Toy Box compiles and scopes them under the app root. Keep each
class complete in source instead of constructing names such as
`bg-${color}-500`.

The supported semantic color families are `background`/`foreground`,
`card`/`card-foreground`, `popover`/`popover-foreground`,
`primary`/`primary-foreground`, `secondary`/`secondary-foreground`,
`muted`/`muted-foreground`, `accent`/`accent-foreground`, `destructive`,
`border`, `input`, and `ring`.

`accent` is the workspace's configurable emphasis color. Pair a solid
`bg-accent` with `text-accent-foreground`. Do not assume `text-accent` contrasts
with the page background, and give important selected or saved states a
non-color cue such as a border, fill, shape, or weight change.

Use the accent deliberately for primary actions, selected states, and other
high-salience cues. `AppButton` supports an `accent` variant for a solid action,
and provided control variants already use the accent for applicable hover and
selected states. A product-specific static Tailwind color is appropriate when it
meaningfully supports the app's identity. Verify it in both light and dark themes.

`AppShell` is a CSS container, so use container variants such as `@md:` and
`@4xl:` for pane-responsive layouts rather than viewport variants such as `md:`
or `lg:`.

For CSS Tailwind cannot express, render a `<style>` element and scope every
selector beneath a unique app-owned attribute rendered by the component, such
as `[data-release-board]`. Do not depend on the host's generated scope ID or
create stylesheet sidecars.

### App Frame

- Use `AppShell` as the root. It applies host colors, scrolling, and the
  container-query boundary.
- Use `AppHeader` for top-level chrome. It reserves space for host pane actions;
  render visible titles, icons, and controls as children rather than using the
  native tooltip-only `title` attribute.

Apps run inside a pane in the broader Toy Box workspace. Prefer normal or
pane-relative layout. Use viewport-fixed positioning only when it is genuinely
part of the interaction, and verify it in hosted desktop and mobile panes.

### Controls and Feedback

- `AppButton`, `AppInput`, `AppTextarea`, `AppSelect`, `AppToggle`, and
  `AppBadge` provide Toy Box's themed controls and variants. Prefer them when
  their semantics fit; use ordinary HTML for app-specific composition.
- Compose `AppSelect` from `AppSelectTrigger`, `AppSelectValue`,
  `AppSelectContent`, and `AppSelectItem`. Control it with `value` and
  `onValueChange` when the selection belongs to app state. `AppToggle` uses
  `pressed` and `onPressedChange` for the same controlled pattern.
- `AppScrollableFade` is the standard scrollable container and the preferred
  treatment for text labels that may overflow. It scrolls horizontally by
  default and fades overflowing edges. Add `whitespace-nowrap` for a single-line
  label instead of truncating content that should remain readable. Set
  `axis="vertical"` and constrain `rootClassName` for a vertical region.
- `AppEmptyState` gives empty collections and initial screens consistent
  spacing, typography, and muted treatment. Pass `title`, optional
  `description`, and optional children for an action or illustration.
- `AppAlert` gives failures consistent alert semantics and destructive styling.
  Render the error as its children and use `className` only for surrounding
  layout.
- `AppSkeleton` gives loading placeholders the standard animated muted surface.
  Set its dimensions with `className` to match the content being loaded.
- `AppSessionStatus` renders a session's standard Running, Waiting, Idle, or
  Finished badge. Pass the reactive `session.status` value directly.
- `AppSessionToggle` renders the current surface's standard Open/Close control
  for a session. Pass its `sessionId`; the component subscribes to pane state
  and performs the toggle itself. Pass children only when a compact or
  app-specific button label is more useful than the standard control.
- `AppSessionPreview` wraps session content with the standard desktop hover
  preview. Pass its `sessionId`; previewing is passive and does not mark the
  session read.

### Pickers

- Use `AppModelPicker` when the user should choose the model for a new session
  or worker. It takes `{ value, onValueChange }`; initialize it from
  `workspace.defaultModel` and render it only when non-null. Keep the returned
  configuration intact when storing or passing it to session and worker actions;
  the shared picker and Sessions handle provider identity and model options.
  Store it as an opaque JSON object in the app state schema (`{ "type": "object" }`)
  instead of enumerating its fields. Import the `ModelConfiguration` type from
  `@toy-box/sdk` when restoring that picker-produced value from opaque state.
  App state already handles JSON serialization; session and worker APIs validate
  the configuration when it is submitted.
- Use `AppLocationPicker` when work may run in a chosen directory or worktree.
  It takes `{ value, onValueChange, useWorktree?, onUseWorktreeChange? }`. Keep
  the directory value as `string | null` to match `onValueChange`.
- Use `AppFilePicker` when the user should choose or create a file on the host.
  It takes `{ value?, onValueChange, extensions?, className? }`, displays the selected file,
  and returns a machine `WorkspaceFile` that can be passed directly to the file
  and pane actions. Pass dot-prefixed `extensions` such as `[".md", ".mdx"]`
  to show and create only those file types. Use
  `type MachineFile = Extract<WorkspaceFile, { kind: "machine" }>` when storing
  that narrower value.
- Use `AppSharePicker` to offer MIME-typed JSON to a compatible saved app. Pass
  `{ mimeType, content, label?, className?, disabled? }`. Both artifact and
  installed apps may send shares.

## SDK APIs

The SDK has one portable surface and one saved-instance extension:

- Both artifact and installed apps may use `useWorkspace`, `useChannels`, `useChannel`, `useFile`,
  `useAppActions`, `AppSharePicker`, the design-system components, and React
  mount-local state.
- Only installed saved apps may use `useApp`, receive or consume pending shares,
  persist durable state, or own app workers.
- Only an installed definition that opens a file in an editor pane receives that
  file from `useOpenedFile`.

### Utilities

Use `createId()` for opaque IDs used by the surface. It uses browser randomness
that remains available when Toy Box is opened over an HTTP LAN origin, where
`crypto.randomUUID()` is unavailable.

### Saved App Instance and Durable State

`useApp()` is available only to an installed saved app. It returns the current
instance metadata, pending shares addressed to it, manifest-validated durable
state, its updater, and the complete saved-app actions described below. Use its
state for JSON data that should survive closing the app and stay synchronized
across mounts and clients:

```tsx
const { id, title, state, shares, updateState, actions } = useApp();

await updateState((draft) => {
  draft.value = nextValue;
});
```

The app compiler specializes this parameterless hook from `app.json`, so `state`
and every draft are fully typed without a TS interface or local validator. When a
helper needs a named type, derive it instead of restating it:

```ts
type AppState = ReturnType<typeof useApp>["state"];
type Item = AppState["items"][number];
```

`updateState` supplies a private draft of the latest state. Mutate that draft and
return nothing; returning a complete replacement is also supported. Every completed
recipe is validated against the manifest schema before it appears optimistically or
reaches the server. The recipe may run again during conflict replay, so keep it
synchronous and derive the change only from its arguments and values captured before
the call. Keep schema revisions compatible with existing instances; use `get_app`
to inspect them before intentionally changing the state shape.

Interaction state that should reset with the mounted component belongs in React.
A single `app.tsx` may define module-level child components, but module-level
mutable state leaks between instances and mounts. Derive app and workspace values
during render instead of mirroring them into local state. Reserve effects for
external resources and clean up ongoing resources.

Artifact apps have no durable app state. Keep their surface data in React or in
an explicitly selected file or session. React state resets when the artifact
surface remounts, including after a source revision replaces the compiled
component.

### Workspace State

Use `useWorkspace(selector)` for the smallest reactive workspace projection the
component needs:

```ts
type AppSession = Session & {
  status: "running" | "waiting" | "background" | "idle" | "unread";
  kind: "standard" | "automation" | "hyper";
  children: AppSession[];
};

type AppWorkspace = {
  sessions: AppSession[];
  apps: Array<{
    id: string;
    definitionId: string;
    title: string;
    revision: number;
    updatedAt: string;
    accepts: string[];
  }>;
  shares: AppShare[];
  models: readonly Model[];
  defaultModel: ModelConfiguration | null;
  openSessionIds: string[];
  openFiles: WorkspaceFile[];
  workers: Array<{
    sessionId: string;
    name?: string;
    metadata?: JSONType;
  }>;
};

const sessions = useWorkspace((workspace) => workspace.sessions);
```

`AppSession`, `Session`, `SessionContext`, `Model`, and `ModelConfiguration` are
exported by `@toy-box/sdk`. The session catalog fields pass
through unchanged: `id`, optional `provider: { id, sessionId? }`, optional `title`,
`createdAt` and `updatedAt` as `Date` values, optional `context` containing
`directory`, `gitRoot`, `repository`, and `branch`, for a session in its own
worktree, `worktree: { path, branch, baseBranch }`, and optional `group`, which is
`"pinned"` or `"archived"` once the user files the session there.
No provider means the session has not started. The status type is shared with the
workspace. Use `session.id` with session actions and controls,
`session.context?.directory` for its directory, and a display fallback such as
`session.title ?? "Untitled session"` when needed.
Git fields are presentation metadata, not inputs to session creation.

Use this data to render live session status, durable child-session trees,
available models, saved apps, visible panes, and, for a saved app, active
app-owned workers.
`sessions` contains top-level standard, automation, and Hyper sessions; each `children` array
contains the session- and file-owned worker sessions rooted beneath it. `workers`
is already scoped to the current saved app instance; artifact apps receive empty
`workers` and `shares` arrays because they do not fabricate an instance owner.
Worker metadata should identify app-specific work, not repeat ownership or carry
prompts and results. Workers disappear when they finish, so this collection is
active execution rather than history.

`sessions` is the global summary catalog and may be large. Store session IDs in
app state instead of copying session records, resolve those IDs from this live
projection, and filter or cap interactive rows before rendering them. Scanning
the summaries is cheap; mounting hundreds of controls usually is not.

### Channels

`useChannels()` returns the same live catalog used by the Channels sidebar:

```tsx
const channels = useChannels();

return channels.map(({ channel, agents, status }) => (
  <div key={channel.id}>
    {channel.name} · {status ?? "Read"}
    {agents
      .filter((agent) => agent.isWorking)
      .map((agent) => agent.name)
      .join(", ")}
  </div>
));
```

Each result contains `channel`, `agents` (identities plus `isWorking`), and
`status`: `"waiting"` for a pending user reply, otherwise `"finished"` for unread task
completion, `"unread"` for unread messages meant for you rather than agents talking among
themselves, or `null`. Opening an app does not mark
channels read. The hook shares the host's catalog and workspace caches and uses Suspense
while loading; errors reach the app's error boundary. It does not open channel detail
streams, so `channel` has no `tasks` and agents have no waiting or status text. Read
them from `useChannel`. Store selected channel IDs in app state rather than copying
catalog entries.

`useChannel(channelId, { visible = true, mode = "active" } = {})` subscribes to one
channel using the same Query cache, stream, reducer, history, and post mutation as
the native channel pane. Mount it in a child keyed by the selected channel ID:

```tsx
function Office({ channelId }: { channelId: string }) {
  const { state, loadPrevious, postMessage } = useChannel(channelId, { mode: "passive" });
  if (!state) return <AppSkeleton />;
  return (
    <>
      <h2>{state.channel.name}</h2>
      <button onClick={() => postMessage({ content: "Hello, team!" })}>Say hello</button>
    </>
  );
}
```

`state` is the canonical `ChannelState`: channel metadata and tasks, lead, members,
messages, pending `request`, artifacts, and routines. `presence` maps each agent ID
to its live presence. Use it to place agents in working, waiting, error, or idle areas;
working and waiting may include `text`, waiting includes optional `wakeAt` and `wakeCommand`,
and error's `text` says why the agent's last run failed.
Avatars contain a hex `color` and SVG path `mark` in a 24×24 viewBox. Artifact `file`s work with `useFile` and `actions.openFile`.
A task's `artifactId` is the `id` of its artifact in `state.artifacts`. `channelTasksDiff(tasks)`
sums their direct and reported descendant diffs, or returns `undefined` when none are reported;
pass `[task]` for one subtree. It reuses the Channels logic.
`loadPrevious(sequence?)` loads one older page or pages through a target message.
`postMessage({ content, attachments? })` shows the message right away and resolves with the stored
message. If the send fails, it removes that copy and rejects, so clear a draft only after it resolves.

The default `mode: "active"` marks visible content read. Set `mode: "passive"`
for previews and visualizations. `unreadAfter` is the reader's stable unread divider.
Set `visible: false` when the surface
is hidden. Page visibility is handled automatically. Query keeps one stream per
channel until its final observer detaches, preserving cached state for incremental
reconnection. Errors and deletion reach the app error boundary; a catalog picker
can unmount a selected channel when it disappears from `useChannels()`.

### Live Workspace Files

Use `useFile(file, mode)` when the app mounts a live file surface. It
is the same lifecycle used by Toy Box editor panes: it reads the initial file,
watches external changes, serializes and debounces saves, suppresses the watch
echo from its own writes, exposes file-owned workers, and flushes pending edits
before a worker starts or the surface unmounts.

```ts
type WorkspaceFileMode = "read" | "edit" | "shared";

type WorkspaceFileState = {
  content: string | null;
  revision: number;
  isReady: boolean;
  isLoading: boolean;
  isSaving: boolean;
  error: string | null;
  save(content: string): void;
  flush(options?: { notifyAgent?: boolean }): Promise<void>;
  workers: Array<{
    sessionId: string;
    name?: string;
    metadata?: JSONType;
  }>;
  spawnWorker?(request: {
    name?: string;
    prompt: string;
    metadata?: JSONType;
  }): Promise<{ sessionId: string }>;
  cancelWorker(workerSessionId: string): Promise<void>;
};

const fileState = useFile(file, "edit");
```

`content` and `revision` are the latest external baseline; an editable renderer
owns its draft buffer and passes changes to `save`. Use `flush` only when an
operation must await pending writes. The hook uses `shared` mode to notify a
session file's owning agent after edits. The app must honor `read` mode in its
controls because modes are presentation policy, not a security boundary.

One mounted hook owns one stable file identity and keeps that file watched while it's mounted.
When a picker changes the file, key a child file-surface component by the
file's identity so React remounts the complete lifecycle. Mount the hook for
active files, not for bulk file listings.

`spawnWorker` is available only for session files. It flushes pending edits and
starts an ephemeral, file-owned worker whose result belongs in that file. Its
pending workers appear in this hook's `workers` array and in any editor showing
the same file. Call `actions.waitForSession(worker.sessionId)` immediately
after spawning when the UI needs the final assistant response or completion
status. Ephemeral worker completion is not retained as history. Use
the saved app's `actions.spawnWorker` instead when the result belongs in its
durable app state.

### Opened File

When a definition's manifest `opens` a file's extension, Toy Box renders that
file's editor pane with the app and no saved instance. `useOpenedFile()` returns
the pane's own `useFile` lifecycle with its `file` and `mode`, and returns null
in any other surface. `useApp()` is unavailable in an editor pane, so handle
null when the same definition also runs as a saved app.

```tsx
import { useOpenedFile, type OpenedFile } from "@toy-box/sdk";
import { useState } from "react";

export default function App() {
  const opened = useOpenedFile();
  if (!opened) return null;
  return <Editor key={opened.revision} opened={opened} />;
}

function Editor({ opened }: { opened: OpenedFile }) {
  const [draft, setDraft] = useState(opened.content ?? "");
  return (
    <textarea
      readOnly={opened.mode === "read"}
      value={draft}
      onChange={(event) => {
        setDraft(event.target.value);
        opened.save(event.target.value);
      }}
    />
  );
}
```

Seed the draft buffer from `content` once and reset it only when `revision`
changes, because own saves don't advance it and an external write does. Call
the current render's `save` rather than one captured at mount, and never call
`save` in `read` mode. The pane already shows saving, mode, and file-worker
controls, so the app renders only the file's content.

### Actions

The complete saved-app action contract is:

```ts
type AppActions = {
  consumeShare(shareId: string): Promise<boolean>;
  createSession(input: SessionLaunch & { open?: boolean }): Promise<{ sessionId: string }>;
  spawnWorker(
    input: SessionLaunch & {
      name?: string;
      metadata?: JSONType;
      ephemeral?: boolean;
    },
  ): Promise<{ sessionId: string }>;
  waitForSession(sessionId: string, timeoutMs?: number): Promise<SessionCompletion>;
  cancelWorker(sessionId: string): Promise<boolean>;
  deleteSession(sessionId: string): Promise<void>;
  deliverMessage(sessionId: string, message: SessionMessage): Promise<void>;
  abortSession(sessionId: string): Promise<void>;
  openSession(sessionId: string): void;
  closeSession(sessionId: string): void;
  toggleSession(sessionId: string): void;
  openFile(file: WorkspaceFile, mode?: "read" | "edit" | "shared"): void;
  closeFile(file: WorkspaceFile): void;
  toggleFile(file: WorkspaceFile, mode?: "read" | "edit" | "shared"): void;
  readFile(file: WorkspaceFile): Promise<string>;
  writeFile(file: WorkspaceFile, content: string): Promise<void>;
};

type SessionMessage = {
  clientId?: string;
  content: string;
  attachments?: Array<{ mimeType: string; base64: string }>;
  model?: ModelConfiguration;
  immediate?: true;
};

type SessionLocation = {
  directory?: string;
  useWorktree?: boolean;
};

type SessionLaunch = {
  message: SessionMessage;
  location?: SessionLocation;
};

type SessionCompletion = {
  status: "completed" | "failed" | "timed_out";
  response?: string;
  error?: string;
};

type AppShare = {
  id: string;
  sourceAppId: string | null;
  targetAppId: string;
  mimeType: string;
  content: JSONType;
  createdAt: string;
};

type WorkspaceFile =
  | { kind: "session"; sessionId: string; path: string }
  | { kind: "machine"; path: string };
```

In an artifact app, use `const actions = useAppActions()`. It exposes every
operation above except `consumeShare`, `spawnWorker`, and `cancelWorker`. A saved
app receives the complete contract from `useApp().actions`; `useAppActions()`
remains available when a component needs only portable operations.

#### App Shares

Any artifact or installed app may use `AppSharePicker` to send a share. Give it a
MIME type and any small JSON content; the picker discovers compatible saved
instances, persists the target-owned share, and opens the receiver on the current
workspace surface. `sourceAppId` is provenance when the sender is saved and null
when it is an artifact. Standard types such as `text/plain`, `text/markdown`, and
`text/uri-list` carry strings; custom types may carry any agreed JSON shape.
`x-session-launch` carries a `SessionLaunch`, but sharing it does not create a
session or execute the receiver.

Shares addressed to the mounted instance appear in `useApp().shares`, including
when they were created while the app was closed. Import a share into the app's
own state or workflow, then call `consumeShare` only after that acceptance is
durable. A receiver interprets and, when necessary, validates content according
to its MIME type; the share transport deliberately does not know payload schemas.

#### Sessions

Use `createSession` when the conversation itself is durable, user-visible
product data. Set `open: true` only when it should open immediately; otherwise
save the returned ID and let the user open or close its pane. Use
`deliverMessage`, `abortSession`, and `deleteSession` to manage a session the app
owns or explicitly presents. `waitForSession` waits for a session's current
execution, whether it is an ordinary session or a worker. Its optional timeout
ends only the wait; use `abortSession`, or a saved app's `cancelWorker`, when the
app should stop the underlying work. A wait on a canceled worker resolves as
`failed` with the cancel message.

#### App-Owned Workers

App-owned workers require an installed saved app.

Use `spawnWorker` when an execution is an app-owned implementation detail. Workers
stay out of the session list and can update only their owning app. They are
ephemeral by default, so call `waitForSession` when the app needs their final
response or completion status. Set `ephemeral: false` only for a multi-turn
worker that must remain available after its initial execution; persist that
session ID in app state, use `deliverMessage` for follow-ups, and delete it when
it is no longer needed. The app deletes all of its workers when the instance is
deleted, regardless of their lifetime.

`workspace.workers` contains only currently queued or running workers. A
spawned worker appears there by the time `spawnWorker` resolves. Use `name` and
JSON `metadata` for active-work UI and correlation. Persist only durable worker
IDs that the app must contact again. The collection is already scoped to this
app instance, so do not add app IDs or ownership filters.

App-owned workers execute independently. Let them run in parallel when their
tasks are independent; gate or batch them in app logic only when the product
workflow requires ordering. For serial work, await `waitForSession` before
spawning the next worker. Revision conflicts remain the state-write boundary.

Toy Box gives the worker owner-scoped tools to read the latest app state and
revision on demand, persist a complete next state, and recover from conflicts.
Describe the task and say whether its deliverable is a durable state
transformation or a final response; do not repeat the protocol or serialize
current state:

```tsx
const { actions } = useApp();
const defaultModel = useWorkspace((workspace) => workspace.defaultModel);
const workers = useWorkspace((workspace) => workspace.workers);

async function generate() {
  if (!defaultModel || workers.length > 0) return;
  await actions.spawnWorker({
    message: {
      model: defaultModel,
      content:
        'Generate the requested value, replace "generatedValue" in app state, and preserve every other field.',
    },
  });
}
```

#### Files and Panes

Use `readFile` and `writeFile` for one-off file operations. Use `useFile` when
the app presents a file continuously and needs live
updates, queued saves, modes, or file-owned workers. A file that isn't UTF-8
text can't be read: `readFile` rejects with "This file isn't text.", and
`useFile` reports it as `error` with null `content`. Use `AppFilePicker` instead
of asking the user to type an absolute host path when interactive selection
makes sense.

Use the open, close, and toggle actions to publish a session or file beside the
app. Publication belongs to the containing Main or Hyper surface, so app code
never chooses a host.

React Compiler runs during artifact validation and installed-app registration,
so write render calculations and handlers directly; do not add `memo`, `useMemo`,
or `useCallback` solely for render optimization. Keep render behavior
deterministic, use stable keys and accessible labels, and call mutations only
from user actions.
