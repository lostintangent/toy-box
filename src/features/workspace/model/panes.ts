export const MAX_WORKSPACE_PANES = 4;
export const MAX_HYPER_PANES = 6;

/** The pane kinds features declare, keyed by kind, with the parameters each kind's panes carry.
 *  A feature augments this from its model, and its `panes.tsx` declares how they're shown. */
export interface WorkspacePanes {}

/** Browser-local content identity shared by grid, pager, and Hyper hosts, of any kind or of one.
 *  `id` is a pane's mounted identity, and `sessionId` names the session it belongs to, if any. */
export type WorkspacePane<Kind extends keyof WorkspacePanes = keyof WorkspacePanes> = {
  [K in Kind]: { kind: K; id: string; sessionId?: string } & WorkspacePanes[K];
}[Kind];

/** A pane's id is its kind and the key of its content, so the same content is always one pane. */
export function createPane<Kind extends keyof WorkspacePanes>(
  kind: Kind,
  key: string,
  params: WorkspacePanes[Kind] & { sessionId?: string },
): WorkspacePane<Kind> {
  return { kind, id: `${kind}:${key}`, ...params } as WorkspacePane<Kind>;
}

/** The browser-local pane graph, keyed by the pane that published each edge. */
export type PanePublications = Readonly<Record<string, readonly WorkspacePane[]>>;

type DeriveVisibleWorkspacePanesOptions = {
  /** Every pane the surface's roots reach, in the order `deriveReachablePanes` gives them. */
  reachablePanes: readonly WorkspacePane[];
  panePublications: PanePublications;
  maxVisible?: number;
  focusedPaneId?: string | null;
};

/** The panes a surface shows: the first it reaches, within its capacity. */
export function deriveVisibleWorkspacePanes({
  reachablePanes,
  panePublications,
  maxVisible = MAX_WORKSPACE_PANES,
  focusedPaneId,
}: DeriveVisibleWorkspacePanesOptions): WorkspacePane[] {
  const visiblePanes = reachablePanes.slice(0, maxVisible);

  // An explicit focus request can select a published pane beyond the grid
  // capacity. Replace an unrelated pane, retaining the publishers that keep
  // the requested surface alive. Clearing focus restores the ordinary order.
  const focusedPane =
    focusedPaneId && reachablePanes.slice(maxVisible).find(({ id }) => id === focusedPaneId);
  if (focusedPane) {
    for (let index = visiblePanes.length - 1; index >= 0; index--) {
      const pane = visiblePanes[index]!;
      if (deriveReachablePanes([pane], panePublications).some(({ id }) => id === focusedPaneId))
        continue;
      visiblePanes[index] = focusedPane;
      break;
    }
  }

  return visiblePanes;
}

/**
 * The panes a workspace presents as open: the roots a navigation targets, already open while it
 * commits, and the other panes it shows, such as those its roots link. A root the navigation
 * leaves is no longer open.
 */
export function deriveOpenPaneIds({
  visiblePanes,
  rootIds,
  targetRootIds,
}: {
  visiblePanes: readonly WorkspacePane[];
  rootIds: readonly string[];
  targetRootIds: readonly string[];
}): Set<string> {
  return new Set([
    ...visiblePanes.flatMap(({ id }) => (rootIds.includes(id) ? [] : [id])),
    ...targetRootIds,
  ]);
}

/** Every pane the roots reach: the roots, then breadth-first the panes each publishes, in the
 *  order it publishes them. */
export function deriveReachablePanes(
  rootPanes: readonly WorkspacePane[],
  panePublications: PanePublications,
): WorkspacePane[] {
  const reachablePanes: WorkspacePane[] = [];
  const seenPaneIds = new Set<string>();
  const reach = (pane: WorkspacePane) => {
    if (seenPaneIds.has(pane.id)) return;
    seenPaneIds.add(pane.id);
    reachablePanes.push(pane);
  };

  rootPanes.forEach(reach);
  // The list is its own queue: each pane's links join its end as the pane is reached.
  for (let index = 0; index < reachablePanes.length; index++) {
    (panePublications[reachablePanes[index]!.id] ?? []).forEach(reach);
  }
  return reachablePanes;
}
