import { createStore } from "@tanstack/store";
import {
  topLevelElements,
  type HistoryEntry,
  type Point,
  type Rect,
  type Size,
  type StyleChange,
  type SvgDocument,
} from "../document";
import { recordHistoryEntry, redoHistory, undoHistory } from "../document/history";
import { styleElements } from "../document/style";
import type { EditorState, Gesture, Tool, Viewport } from "./types";
import {
  DEFAULT_VIEWPORT,
  fitViewport,
  panViewport,
  resolveViewport,
  toDocumentPoint,
  transformViewport,
  zoomViewport,
} from "./viewport";

/** Creates the complete ephemeral editor state layered over one SVG document. */
export function createEditorStore(document: SvgDocument, readOnly: boolean) {
  const initialState: EditorState = {
    readOnly,
    viewport: DEFAULT_VIEWPORT,
    activeTool: "hand",
    styleDefaults: {
      color: null,
      strokeWidth: 4,
      fill: null,
      fontSize: 16,
    },
    selection: [],
    gesture: null,
    history: { undoStack: [], redoStack: [] },
  };
  return createStore(initialState, ({ setState, get }) => {
    function commit(entry: HistoryEntry | null): boolean {
      if (!entry) return false;
      setState((current) => ({
        ...current,
        history: recordHistoryEntry(current.history, entry),
      }));
      document.publishSource();
      return true;
    }

    // Refuse commands during a gesture rather than queue them. Gesture owners and native text
    // editing have already mutated the DOM, so they commit directly, since guarding completion
    // would be too late.
    function edit(mutate: () => HistoryEntry | null): boolean {
      if (!canEditDocument(get())) return false;
      return commit(mutate());
    }

    function traverseHistory(direction: "undo" | "redo"): boolean {
      if (!canEditDocument(get())) return false;
      const history =
        direction === "undo" ? undoHistory(get().history) : redoHistory(get().history);
      if (!history) return false;

      const root = document.getSnapshot().root;
      setState((current) => ({
        ...current,
        history,
        selection: root ? current.selection.filter((element) => root.contains(element)) : [],
      }));
      document.publishSource();
      return true;
    }

    function setManualViewport(
      position: (viewport: Viewport) => Pick<Viewport, "zoom" | "panX" | "panY">,
    ): void {
      setState((current) => ({
        ...current,
        viewport: positionViewport(
          current.viewport,
          { type: "manual" },
          position(current.viewport),
        ),
      }));
    }

    return {
      setReadOnly: (nextReadOnly: boolean) => {
        setState((current) =>
          current.readOnly === nextReadOnly ? current : { ...current, readOnly: nextReadOnly },
        );
      },
      loadDocument: (source: string) => {
        document.load(source);
        setState((current) => ({
          ...current,
          gesture: null,
          selection: [],
          viewport: resizeViewport(
            current.viewport,
            document.getSnapshot().page,
            current.viewport.size,
          ),
          history: { undoStack: [], redoStack: [] },
        }));
      },
      activateTool: (activeTool: Tool) => {
        setState((current) =>
          current.activeTool === activeTool ? current : { ...current, activeTool, selection: [] },
        );
      },
      changeStyle: (change: StyleChange) => {
        edit(() => {
          // The select tool styles the selection, even when its value already matches.
          const current = get();
          if (resolveActiveTool(current) === "select") {
            return styleElements(document, current.selection, change);
          }
          setState((state) => ({
            ...state,
            styleDefaults: { ...state.styleDefaults, [change.property]: change.value },
          }));
          return null;
        });
      },
      beginGesture: (gesture: Gesture) => {
        if (get().gesture) return false;
        setState((current) => ({ ...current, gesture }));
        return true;
      },
      updateGesture: (gesture: Gesture) => {
        if (!get().gesture) return;
        setState((current) => ({ ...current, gesture }));
      },
      endGesture: () => {
        setState((current) => (current.gesture ? { ...current, gesture: null } : current));
      },
      select: (selection: readonly SVGGraphicsElement[]) => {
        const nextSelection = topLevelElements(selection);
        setState((current) => {
          const nextTool = nextSelection.length > 0 ? "select" : current.activeTool;
          return sameElements(current.selection, nextSelection) && current.activeTool === nextTool
            ? current
            : { ...current, activeTool: nextTool, selection: nextSelection };
        });
      },
      insertImage: (source: string, size: Size) => {
        return edit(() => {
          const current = get();
          if (current.viewport.size.width <= 0 || current.viewport.size.height <= 0) return null;
          const center = toDocumentPoint(current.viewport, {
            x: current.viewport.size.width / 2,
            y: current.viewport.size.height / 2,
          });
          const { image, entry } = document.appendImage(source, center, size);
          const bounds = {
            x: center.x - size.width / 2,
            y: center.y - size.height / 2,
            width: size.width,
            height: size.height,
          };

          setState((state) => ({
            ...state,
            activeTool: "select",
            selection: [image],
            viewport: positionViewport(
              state.viewport,
              { type: "manual" },
              fitViewport(
                bounds,
                state.viewport.size.width,
                state.viewport.size.height,
                Math.min(state.viewport.zoom, 1),
              ),
            ),
          }));
          return entry;
        });
      },
      clear: () => {
        return edit(() => {
          const entry = document.clearVisibleContent();
          if (entry) setState((state) => ({ ...state, selection: [] }));
          return entry;
        });
      },
      edit,
      commit,
      resizeViewport: (size: Size) => {
        setState((current) => ({
          ...current,
          viewport: resizeViewport(current.viewport, document.getSnapshot().page, size),
        }));
      },
      fitContent: () => {
        const bounds = document.measureContentBounds();
        setState((current) => ({
          ...current,
          viewport: positionViewport(
            current.viewport,
            { type: "fit-bounds", bounds },
            fitViewport(bounds, current.viewport.size.width, current.viewport.size.height),
          ),
        }));
      },
      zoomAt: (direction: "in" | "out", viewportPoint?: Point) => {
        setManualViewport((viewport) => zoomViewport(viewport, direction, viewportPoint));
      },
      panBy: (viewportDelta: Point) => {
        setManualViewport((viewport) => panViewport(viewport, viewportDelta));
      },
      transformViewport: (scale: number, from: Point, to: Point) => {
        setManualViewport((viewport) => transformViewport(viewport, scale, from, to));
      },
      undo: () => {
        return traverseHistory("undo");
      },
      redo: () => {
        return traverseHistory("redo");
      },
    };
  });
}

export type EditorStore = ReturnType<typeof createEditorStore>;

export function canEditDocument(state: Pick<EditorState, "readOnly" | "gesture">): boolean {
  return !state.readOnly && state.gesture === null;
}

export function resolveActiveTool(state: Pick<EditorState, "activeTool" | "readOnly">): Tool {
  return state.readOnly ? "hand" : state.activeTool;
}

export function styleColor(
  state: Pick<EditorState, "styleDefaults">,
  themeForegroundColor: string,
): string {
  return state.styleDefaults.color ?? themeForegroundColor;
}

function resizeViewport(viewport: Viewport, page: Rect, size: Size): Viewport {
  if (viewport.mode.type === "manual") return { ...viewport, size };
  const position = resolveViewport(viewport.mode, page, size);
  return { ...viewport, ...position, size };
}

function positionViewport(
  viewport: Viewport,
  mode: Viewport["mode"],
  position: Pick<Viewport, "zoom" | "panX" | "panY">,
): Viewport {
  return { ...viewport, mode, ...position };
}

function sameElements(
  left: readonly SVGGraphicsElement[],
  right: readonly SVGGraphicsElement[],
): boolean {
  return left.length === right.length && left.every((element, index) => element === right[index]);
}
