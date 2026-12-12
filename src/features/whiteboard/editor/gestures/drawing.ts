import type { Fill, HistoryEntry, Point, ShapeTool, SvgDocument } from "../../document";
import { applyHistoryEntry } from "../../document/history";
import {
  createSvgEraserNodes,
  createSvgPath,
  createSvgShape,
  extendStrokePath,
  updateSvgShape,
} from "../../document/nodes";
import type { EditorStore, Tool } from "../../store";
import { pointerCoordinates, type GestureController } from "./gesture";

const MIN_DRAWING_GESTURE_PX = 5;

/** Inserts one provisional native SVG edit and owns its commit or rollback. */
export function startDrawingGesture({
  document,
  store,
  tool,
  start,
  style,
}: {
  document: SvgDocument;
  store: EditorStore;
  tool: Exclude<Tool, "hand" | "select" | "text">;
  start: { document: Point; viewport: Point };
  style: { color: string; width: number; fill?: Fill };
}): GestureController | null {
  if (!store.actions.beginGesture({ type: "draw" })) return null;
  if (tool !== "pen" && tool !== "eraser") {
    return startShapeGesture(document, store, tool, start, style);
  }
  // A pen stroke and an eraser stroke grow the same way, and differ only in how they enter the
  // document.
  const eraser =
    tool === "eraser"
      ? createSvgEraserNodes(document.root, document.page, [start.document], style.width)
      : undefined;
  const path = eraser?.path ?? createSvgPath(document.root, [start.document], style);
  const entry = eraser ? document.eraseVisibleContent(eraser) : document.appendElement(path);
  let extended = false;
  return drawingGesture(
    store,
    entry,
    ({ document: point }) => {
      extendStrokePath(path, point);
      extended = true;
    },
    () => extended,
  );
}

function startShapeGesture(
  document: SvgDocument,
  store: EditorStore,
  shape: ShapeTool,
  start: { document: Point; viewport: Point },
  style: { color: string; width: number; fill?: Fill },
) {
  let viewportEnd = start.viewport;
  const created = createSvgShape(document.root, shape, start.document, start.document, style);
  const entry = document.appendElement(created.element, created.definitions);
  return drawingGesture(
    store,
    entry,
    ({ document: end, viewport }) => {
      viewportEnd = viewport;
      updateSvgShape(created.element, shape, start.document, end);
    },
    () =>
      Math.hypot(viewportEnd.x - start.viewport.x, viewportEnd.y - start.viewport.y) >=
      MIN_DRAWING_GESTURE_PX,
  );
}

function drawingGesture(
  store: EditorStore,
  entry: HistoryEntry,
  update: (point: { document: Point; viewport: Point }) => void,
  isComplete: () => boolean,
): GestureController {
  return {
    update(event) {
      update(pointerCoordinates(store, event));
    },
    finish(outcome) {
      if (outcome === "commit" && isComplete()) store.actions.commit(entry);
      else applyHistoryEntry(entry, "undo");
    },
  };
}
