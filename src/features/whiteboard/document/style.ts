import type { SvgDocument, SvgDocumentSnapshot } from "./document";
import {
  createAttributesHistoryEntry,
  createCompoundHistoryEntry,
  snapshotAttribute,
  type HistoryEntry,
} from "./history";
import { resolveFill } from "./nodes";

export type Fill = {
  color: string;
  style: "solid" | "diagonal" | "cross" | "dots";
};

export type StyleChange =
  | { property: "color"; value: string }
  | { property: "strokeWidth"; value: number }
  | { property: "fill"; value: Fill | null }
  | { property: "fontSize"; value: number };

type ElementStyle = {
  colorElements: readonly SVGGraphicsElement[];
  widthElements: readonly SVGGraphicsElement[];
  fillElements: readonly SVGGraphicsElement[];
  color?: string;
  strokeWidth?: number;
  fill?: Fill;
};

const STYLABLE_ELEMENT_NAMES = new Set([
  "circle",
  "ellipse",
  "line",
  "path",
  "polygon",
  "polyline",
  "rect",
  "text",
]);

/** Projects the common style represented by a set of native SVG elements. */
export function readElementStyle(
  elements: readonly SVGGraphicsElement[],
  snapshot: Pick<SvgDocumentSnapshot, "root">,
): ElementStyle {
  const { root } = snapshot;
  const colorElements = elements.filter((element) =>
    STYLABLE_ELEMENT_NAMES.has(element.localName.toLowerCase()),
  );
  const widthElements = colorElements.filter(
    (element) => element.localName.toLowerCase() !== "text",
  );
  const fillElements = colorElements.filter((element) =>
    ["rect", "ellipse", "circle"].includes(element.localName.toLowerCase()),
  );
  const first = colorElements[0];
  const color = first
    ? (first.getAttribute(first.localName.toLowerCase() === "text" ? "fill" : "stroke") ??
      undefined)
    : undefined;
  const widthValue = widthElements[0]?.getAttribute("stroke-width");
  const strokeWidth =
    widthValue === null || widthValue === undefined ? undefined : Number(widthValue);
  return {
    colorElements,
    widthElements,
    fillElements,
    ...(color ? { color } : {}),
    ...(strokeWidth !== undefined && Number.isFinite(strokeWidth) ? { strokeWidth } : {}),
    ...(root && fillElements[0] ? { fill: readFill(root, fillElements[0]) } : {}),
  };
}

/** Mutates the native attributes supported by a set of SVG elements. */
export function styleElements(
  document: SvgDocument,
  elements: readonly SVGGraphicsElement[],
  change: StyleChange,
): HistoryEntry | null {
  const style = readElementStyle(elements, document.getSnapshot());
  switch (change.property) {
    case "color":
      return setAttribute(style.colorElements, "stroke", change.value);
    case "strokeWidth":
      return setAttribute(style.widthElements, "stroke-width", String(change.value));
    case "fill": {
      if (style.fillElements.length === 0) return null;
      const { value, definitions } = resolveFill(document.root, change.value);
      return createCompoundHistoryEntry([
        document.appendDefinitions(definitions),
        setAttribute(style.fillElements, "fill", value),
      ]);
    }
    case "fontSize":
      return null;
  }
}

/** Sets one attribute on every element as one edit. Text carries its color as its fill. */
function setAttribute(
  elements: readonly SVGGraphicsElement[],
  attribute: string,
  value: string,
): HistoryEntry | null {
  return createAttributesHistoryEntry(
    elements.map((element) => {
      const name =
        attribute === "stroke" && element.localName.toLowerCase() === "text" ? "fill" : attribute;
      const snapshot = snapshotAttribute(element, name);
      element.setAttribute(name, value);
      return snapshot;
    }),
  );
}

function readFill(root: SVGSVGElement, element: SVGGraphicsElement): Fill | undefined {
  const value = element.getAttribute("fill");
  if (!value || value === "none") return undefined;
  const reference = /^url\(#(.+)\)$/u.exec(value)?.[1];
  if (!reference) return { color: value, style: "solid" };
  const pattern = Array.from(root.getElementsByTagName("pattern")).find(
    (candidate) => candidate.getAttribute("id") === reference,
  );
  const definition = pattern?.getAttribute("data-whiteboard-definition");
  if (!definition) return undefined;
  const separator = definition.indexOf(":");
  const patternName = definition.slice(0, separator);
  const color = definition.slice(separator + 1);
  const style =
    patternName === "diagonal" || patternName === "cross" || patternName === "dots"
      ? patternName
      : null;
  return color && style ? { color, style } : undefined;
}
