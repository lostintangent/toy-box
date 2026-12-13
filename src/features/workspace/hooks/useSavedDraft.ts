import { useEffect, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Debouncer } from "@tanstack/pacer/debouncer";
import { getOrCreateClientId } from "@workspace/model/config/clientId";
import { sameSavedDraft, type DraftKey, type SavedDraft } from "@workspace/model/state/drafts";
import { updateDraft } from "@workspace/mutations";
import { useWorkspaceSelector } from "./state";

const DRAFT_SYNC_DELAY_MS = 1500;

/**
 * One composer's draft text, shared across clients. Every composer on a key in this tab shows the
 * saved draft until one edits it, and then they all show that edit, which debounces out. Another
 * client's newer draft replaces the edit, while this tab's own echoes don't. A cleared draft syncs
 * at once, and an edit flushes when the key's last composer unmounts.
 */
export function useSavedDraft(key: DraftKey) {
  const shared = useWorkspaceSelector((workspace) => workspace.drafts[key] ?? null);
  const queryClient = useQueryClient();
  const [origin] = useState(getOrCreateClientId);
  const edit = useSyncExternalStore(
    (render) => edits.subscribe(key, render),
    () => edits.get(key),
    () => null,
  );
  const adopted = edit !== null && shouldAdoptSavedDraft(shared, edit.base, origin);

  // The render already shows the adopted draft, so this only drops the edit and its pending save.
  useEffect(() => {
    if (adopted) edits.discard(key);
  }, [adopted, key]);

  return {
    value: (edit && !adopted ? edit.text : shared?.text) ?? "",
    onValueChange: (text: string) =>
      edits.edit(key, text, shared, (text) => updateDraft(queryClient, { key, text, origin })),
  };
}

/** Whether another client's draft replaces this tab's edit, which started from `base`. */
export function shouldAdoptSavedDraft(
  shared: SavedDraft | null,
  base: SavedDraft | null,
  origin: string,
): shared is SavedDraft {
  return shared !== null && shared.origin !== origin && !sameSavedDraft(base ?? undefined, shared);
}

/** An edit and the saved draft it started from. */
type DraftEdit = { text: string; base: SavedDraft | null };
type Save = (text: string) => void;

function createLocalDraft() {
  return {
    edit: null as DraftEdit | null,
    composers: new Set<() => void>(),
    sync: new Debouncer((text: string, save: Save) => save(text), { wait: DRAFT_SYNC_DELAY_MS }),
  };
}

/** This tab's edits, one per key, which its composers share so they agree before an edit syncs. */
export function createDraftEdits() {
  const drafts = new Map<DraftKey, ReturnType<typeof createLocalDraft>>();

  function acquire(key: DraftKey) {
    let draft = drafts.get(key);
    if (!draft) drafts.set(key, (draft = createLocalDraft()));
    return draft;
  }

  function setEdit(key: DraftKey, edit: DraftEdit | null) {
    const draft = acquire(key);
    draft.edit = edit;
    for (const render of draft.composers) render();
    return draft;
  }

  return {
    get: (key: DraftKey) => drafts.get(key)?.edit ?? null,
    subscribe: (key: DraftKey, render: () => void) => {
      const draft = acquire(key);
      draft.composers.add(render);
      return () => {
        draft.composers.delete(render);
        if (draft.composers.size > 0) return;
        draft.sync.flush();
        drafts.delete(key);
      };
    },
    edit: (key: DraftKey, text: string, shared: SavedDraft | null, save: Save) => {
      const current = drafts.get(key)?.edit;
      const { sync } = setEdit(key, { text, base: current ? current.base : shared });
      sync.maybeExecute(text, save);
      if (text === "") sync.flush();
    },
    discard: (key: DraftKey) => {
      if (!drafts.get(key)?.edit) return;
      setEdit(key, null).sync.cancel();
    },
  };
}

const edits = createDraftEdits();
