/** Undo and redo stacks of reversible native-DOM edits. */
export type History = {
  undoStack: readonly HistoryEntry[];
  redoStack: readonly HistoryEntry[];
};

export type HistoryEntry =
  | { type: "attributes"; transitions: readonly AttributeTransition[] }
  | { type: "children"; parent: Element; before: readonly Node[]; after: readonly Node[] }
  | { type: "compound"; entries: readonly HistoryEntry[] };

/** One attribute's value before an edit. Its value after is read when the edit completes. */
export type AttributeSnapshot = {
  readonly element: Element;
  readonly name: string;
  readonly before: string | null;
};

type AttributeTransition = AttributeSnapshot & { readonly after: string | null };

const MAX_SVG_HISTORY_SIZE = 50;

export function snapshotAttribute(element: Element, name: string): AttributeSnapshot {
  return { element, name, before: element.getAttribute(name) };
}

/** Records the snapshotted attributes an edit changed, or null if it changed none. */
export function createAttributesHistoryEntry(
  snapshots: readonly AttributeSnapshot[],
): HistoryEntry | null {
  const transitions = snapshots.flatMap((snapshot) => {
    const after = snapshot.element.getAttribute(snapshot.name);
    return after === snapshot.before ? [] : [{ ...snapshot, after }];
  });
  return transitions.length > 0 ? { type: "attributes", transitions } : null;
}

export function createChildrenHistoryEntry(
  parent: Element,
  before: readonly Node[],
  after: readonly Node[],
): HistoryEntry | null {
  const unchanged =
    before.length === after.length &&
    before.every((node, index) => node === after[index] || node.isEqualNode(after[index]));
  return unchanged ? null : { type: "children", parent, before, after };
}

export function createCompoundHistoryEntry(
  entries: readonly (HistoryEntry | null)[],
): HistoryEntry | null {
  const actualEntries = entries.filter((entry): entry is HistoryEntry => entry !== null);
  if (actualEntries.length === 0) return null;
  return actualEntries.length === 1
    ? actualEntries[0]
    : { type: "compound", entries: actualEntries };
}

export function recordHistoryEntry(history: History, entry: HistoryEntry): History {
  const undoStack = [...history.undoStack, entry].slice(-MAX_SVG_HISTORY_SIZE);
  return { undoStack, redoStack: [] };
}

export function undoHistory(history: History): History | null {
  const entry = history.undoStack.at(-1);
  if (!entry) return null;
  applyHistoryEntry(entry, "undo");
  return {
    undoStack: history.undoStack.slice(0, -1),
    redoStack: [...history.redoStack, entry],
  };
}

export function redoHistory(history: History): History | null {
  const entry = history.redoStack.at(-1);
  if (!entry) return null;
  applyHistoryEntry(entry, "redo");
  return {
    undoStack: [...history.undoStack, entry],
    redoStack: history.redoStack.slice(0, -1),
  };
}

export function applyHistoryEntry(entry: HistoryEntry, direction: "undo" | "redo"): void {
  switch (entry.type) {
    case "attributes": {
      for (const { element, name, before, after } of entry.transitions) {
        const value = direction === "undo" ? before : after;
        if (value === null) element.removeAttribute(name);
        else element.setAttribute(name, value);
      }
      return;
    }
    case "children": {
      replaceChildren(entry.parent, direction === "undo" ? entry.before : entry.after);
      return;
    }
    case "compound": {
      const entries = direction === "undo" ? [...entry.entries].reverse() : entry.entries;
      for (const childEntry of entries) applyHistoryEntry(childEntry, direction);
    }
  }
}

function replaceChildren(parent: Element, children: readonly Node[]): void {
  while (parent.firstChild) parent.removeChild(parent.firstChild);
  for (const child of children) parent.appendChild(child);
}
