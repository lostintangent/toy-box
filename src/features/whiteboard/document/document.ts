import { parseSvgDocument, serializeSvgDocument, SVG_NAMESPACE, validateSvgRoot } from "./source";
import {
  createChildrenHistoryEntry,
  createCompoundHistoryEntry,
  type HistoryEntry,
} from "./history";
import {
  createSvgImage,
  createSvgText,
  type Point,
  type Rect,
  type Size,
  type SvgEraserNodes,
} from "./nodes";

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
const DEFAULT_PAGE: Rect = { x: 0, y: 0, width: 800, height: 600 };
const NON_RENDERING_CONTAINERS = new Set([
  "clippath",
  "defs",
  "desc",
  "filter",
  "lineargradient",
  "marker",
  "mask",
  "metadata",
  "pattern",
  "radialgradient",
  "style",
  "symbol",
  "title",
]);

type SvgSourceIO = {
  parser: Pick<DOMParser, "parseFromString">;
  serializer: Pick<XMLSerializer, "serializeToString">;
};

export type SvgDocumentSnapshot = {
  error: string | null;
  root: SVGSVGElement | null;
  page: Rect;
  isEmpty: boolean;
};

/** The given elements, deduplicated, without any that descend from another given element, so a
 *  group and its descendant are never transformed or removed twice. */
export function topLevelElements<T extends Element>(elements: readonly T[]): T[] {
  const unique = new Set(elements);
  const included: ReadonlySet<Element> = unique;
  return [...unique].filter((element) => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (included.has(parent)) return false;
    }
    return true;
  });
}

/** Owns one parsed SVG document, its mounted DOM, and serialized source. */
export class SvgDocument {
  #shadowRoot: ShadowRoot | null = null;
  #mountStyle: HTMLStyleElement | null = null;
  #editingHost: HTMLElement | null = null;
  #baseUri: string | undefined;
  #authoredXmlBase: string | null = null;
  #snapshot: SvgDocumentSnapshot = {
    error: null,
    root: null,
    page: DEFAULT_PAGE,
    isEmpty: true,
  };
  readonly #listeners = new Set<() => void>();
  readonly #sourceListeners = new Set<(source: string) => void>();
  readonly #sourceIO: SvgSourceIO | undefined;

  constructor(sourceIO?: SvgSourceIO) {
    this.#sourceIO = sourceIO;
  }

  get root(): SVGSVGElement {
    const { root } = this.#snapshot;
    if (!root) throw new Error("The SVG document has not been loaded.");
    return root;
  }

  get page(): Rect {
    return this.#snapshot.page;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): SvgDocumentSnapshot => this.#snapshot;

  subscribeToSource = (listener: (source: string) => void): (() => void) => {
    this.#sourceListeners.add(listener);
    return () => this.#sourceListeners.delete(listener);
  };

  load(content: string): void {
    this.setTextEditing(false);
    const { root = null, error = null } = parseSvgDocument(content, this.#sourceIO?.parser);
    this.#authoredXmlBase = root?.getAttributeNS(XML_NAMESPACE, "base") ?? null;
    // The new root takes its base and mount before observers hear of it.
    if (root) {
      this.#applyRuntimeBase(root);
      this.#mountLoadedRoot(root);
    } else {
      this.#editingHost?.replaceChildren();
    }
    this.#publish({
      error,
      root,
      page: root ? readSvgPage(root) : DEFAULT_PAGE,
      isEmpty: !root || selectionCandidates(root).length === 0,
    });
  }

  mount(host: HTMLDivElement, baseUri?: string): void {
    this.#baseUri = baseUri;
    this.#shadowRoot = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    this.#mountStyle = document.createElement("style");
    this.#mountStyle.textContent = `
      :host, [data-whiteboard-svg-editing-host] {
        display: block;
        width: 100%;
        height: 100%;
        overflow: visible;
        outline: none;
        /* Keep glyph metrics stable across zoom levels instead of refitting every text node. */
        text-rendering: geometricPrecision;
      }
      [data-whiteboard-svg-editing-host] > svg { display: block; width: 100% !important; height: 100% !important; overflow: visible; user-select: none; }
      /* Avoid rebuilding expensive SVG effects while the viewport is moving. */
      :host([data-whiteboard-navigating]) * { filter: none !important; }
      [data-whiteboard-svg-editing-host][contenteditable="true"] {
        caret-color: var(--accent);
      }
      [data-whiteboard-svg-editing-host][contenteditable="true"] svg { user-select: text; }
      a { cursor: inherit; }
    `;
    this.#editingHost = document.createElement("main");
    this.#editingHost.dataset.whiteboardSvgEditingHost = "";
    this.#editingHost.contentEditable = "false";
    this.#editingHost.spellcheck = false;
    this.#applyRuntimeBase();
    this.#mountLoadedRoot();
  }

  unmount(): void {
    this.#shadowRoot?.replaceChildren();
    this.#shadowRoot = null;
    this.#mountStyle = null;
    this.#editingHost = null;
  }

  /** Chromium can't make SVG text content-editable, so the HTML host is editable instead while one
   *  text element is selected. */
  setTextEditing(editable: boolean): void {
    if (!this.#editingHost) return;
    this.#editingHost.contentEditable = editable ? "true" : "false";
    this.#editingHost.spellcheck = editable;
  }

  serialize(): { content: string; error?: never } | { content?: never; error: string } {
    const { root } = this.#snapshot;
    if (!root) return { error: this.#snapshot.error ?? "The SVG document has not been loaded." };
    const validationError = validateSvgRoot(root);
    if (validationError) return { error: validationError };

    const clone = root.cloneNode(true) as SVGSVGElement;
    restoreXmlBase(clone, this.#authoredXmlBase);
    return { content: serializeSvgDocument(clone, this.#sourceIO?.serializer) };
  }

  /** Publishes the current DOM after an editor or browser-managed mutation. */
  publishSource(): boolean {
    const serialized = this.serialize();
    if ("error" in serialized) {
      console.error("Unable to save SVG document:", serialized.error);
      return false;
    }
    const { root } = this.#snapshot;
    this.#publish({ ...this.#snapshot, isEmpty: !root || selectionCandidates(root).length === 0 });
    for (const listener of this.#sourceListeners) listener(serialized.content);
    return true;
  }

  appendText(
    content: string,
    point: Point,
    style: { color: string; fontSize: number; fontFamily: string },
  ): HistoryEntry {
    return this.appendElement(createSvgText(this.root, content, point, style));
  }

  appendImage(dataUrl: string, point: Point, size: Size) {
    const image = createSvgImage(this.root, dataUrl, point, size);
    return { image, entry: this.appendElement(image) };
  }

  importElements(markup: string): { elements: Element[]; error?: never } | { error: string } {
    const parsed = parseSvgDocument(
      `<svg xmlns="${SVG_NAMESPACE}">${markup}</svg>`,
      this.#sourceIO?.parser,
    );
    if (!parsed.root) return { error: parsed.error };
    const elements = Array.from(parsed.root.children).map((element) =>
      this.root.ownerDocument.importNode(element, true),
    );
    return { elements };
  }

  serializeElement(element: Element): string {
    const serializer = this.#sourceIO?.serializer ?? new XMLSerializer();
    return serializer.serializeToString(element);
  }

  appendElements(elements: readonly Element[], parent: Element = this.root): HistoryEntry | null {
    const before = Array.from(parent.childNodes);
    const trailingWhitespace = getTrailingWhitespace(parent);
    for (const element of elements) parent.insertBefore(element, trailingWhitespace);
    return createChildrenHistoryEntry(parent, before, Array.from(parent.childNodes));
  }

  appendElement(
    element: Element,
    definitions: readonly SVGElement[] = [],
    parent: Element = this.root,
  ): HistoryEntry {
    return createCompoundHistoryEntry([
      this.appendDefinitions(definitions),
      this.appendElements([element], parent),
    ])!;
  }

  appendDefinitions(definitions: readonly SVGElement[]): HistoryEntry | null {
    if (definitions.length === 0) return null;
    let defs = Array.from(this.root.children).find(
      (child) => child.localName.toLowerCase() === "defs",
    );
    let creationEntry: HistoryEntry | null = null;
    if (!defs) {
      const before = Array.from(this.root.childNodes);
      defs = this.root.ownerDocument.createElementNS(SVG_NAMESPACE, "defs");
      this.root.insertBefore(defs, this.root.firstChild);
      creationEntry = createChildrenHistoryEntry(
        this.root,
        before,
        Array.from(this.root.childNodes),
      );
    }

    return createCompoundHistoryEntry([creationEntry, this.appendElements(definitions, defs)]);
  }

  deleteElements(elements: readonly Element[]): HistoryEntry | null {
    const topLevel = topLevelElements(elements.filter((element) => this.root.contains(element)));
    const beforeByParent = new Map<Element, readonly Node[]>();
    for (const element of topLevel) {
      const parent = element.parentElement;
      if (!parent) continue;
      if (!beforeByParent.has(parent)) beforeByParent.set(parent, Array.from(parent.childNodes));
      parent.removeChild(element);
    }
    return createCompoundHistoryEntry(
      [...beforeByParent].map(([parent, before]) =>
        createChildrenHistoryEntry(parent, before, Array.from(parent.childNodes)),
      ),
    );
  }

  clearVisibleContent(): HistoryEntry | null {
    const before = Array.from(this.root.childNodes);
    for (const child of Array.from(this.root.children)) {
      if (!NON_RENDERING_CONTAINERS.has(child.localName.toLowerCase())) {
        this.root.removeChild(child);
      }
    }
    return createChildrenHistoryEntry(this.root, before, Array.from(this.root.childNodes));
  }

  eraseVisibleContent({ mask, maskedContent }: SvgEraserNodes): HistoryEntry {
    const definitionEntry = this.appendDefinitions([mask]);
    const rootBefore = Array.from(this.root.childNodes);
    const contentBefore = Array.from(maskedContent.childNodes);
    for (const child of Array.from(this.root.children)) {
      if (NON_RENDERING_CONTAINERS.has(child.localName.toLowerCase())) continue;
      maskedContent.appendChild(child);
    }
    this.root.appendChild(maskedContent);
    return createCompoundHistoryEntry([
      definitionEntry,
      createChildrenHistoryEntry(
        maskedContent,
        contentBefore,
        Array.from(maskedContent.childNodes),
      ),
      createChildrenHistoryEntry(this.root, rootBefore, Array.from(this.root.childNodes)),
    ])!;
  }

  /**
   * Resolves a browser hit path into one editable object: text remains directly
   * editable, named groups act as authored objects, and otherwise the deepest
   * renderable SVG element wins.
   */
  resolveSelectionTarget(path: readonly EventTarget[]): SVGGraphicsElement | null {
    const text = textTargetFromPath(path, this.root);
    if (text) return text;

    let fallback: SVGGraphicsElement | null = null;
    for (const target of path) {
      if (target === this.root) break;
      if (!isElement(target) || !isSelectableElement(target)) continue;
      fallback ??= target as SVGGraphicsElement;
      if (isSemanticGroup(target)) return target as SVGGraphicsElement;
    }
    return fallback;
  }

  /** Enumerates marquee candidates using the same authored-group boundaries as hit testing. */
  listSelectionCandidates(): readonly SVGGraphicsElement[] {
    return selectionCandidates(this.root);
  }

  measureContentBounds(): Rect {
    try {
      const bounds = this.root.getBBox();
      if (bounds.width > 0 && bounds.height > 0) {
        return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      }
    } catch {
      // Detached and empty SVG roots may not expose geometry yet.
    }
    return this.page;
  }

  #applyRuntimeBase(root = this.#snapshot.root): void {
    if (!root) return;
    if (this.#baseUri) root.setAttributeNS(XML_NAMESPACE, "xml:base", this.#baseUri);
    else restoreXmlBase(root, this.#authoredXmlBase);
  }

  #mountLoadedRoot(root = this.#snapshot.root): void {
    if (!this.#shadowRoot || !this.#mountStyle || !this.#editingHost || !root) return;
    this.#editingHost.replaceChildren(root);
    this.#shadowRoot.replaceChildren(this.#mountStyle, this.#editingHost);
  }

  #publish(snapshot: SvgDocumentSnapshot): void {
    this.#snapshot = snapshot;
    for (const listener of this.#listeners) listener();
  }
}

function readSvgPage(root: Element): Rect {
  const viewBox = root
    .getAttribute("viewBox")
    ?.trim()
    .split(/[\s,]+/u)
    .map(Number);
  if (viewBox?.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0) {
    return { x: viewBox[0], y: viewBox[1], width: viewBox[2], height: viewBox[3] };
  }

  const width = parseSvgLength(root.getAttribute("width"));
  const height = parseSvgLength(root.getAttribute("height"));
  return width && height ? { x: 0, y: 0, width, height } : DEFAULT_PAGE;
}

function parseSvgLength(value: string | null): number | null {
  if (!value || value.trim().endsWith("%")) return null;
  const number = Number.parseFloat(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function restoreXmlBase(root: Element, authoredValue: string | null): void {
  if (authoredValue === null) root.removeAttributeNS(XML_NAMESPACE, "base");
  else root.setAttributeNS(XML_NAMESPACE, "xml:base", authoredValue);
}

function getTrailingWhitespace(parent: Element): ChildNode | null {
  const last = parent.lastChild;
  return last?.nodeType === 3 && !last.textContent?.trim() ? (last as ChildNode) : null;
}

function isElement(value: EventTarget): value is Element {
  return "nodeType" in value && (value as Node).nodeType === 1;
}

function isSelectableElement(element: Element): boolean {
  return (
    element.namespaceURI === SVG_NAMESPACE &&
    !element.hasAttribute("data-whiteboard-eraser-bounds") &&
    !NON_RENDERING_CONTAINERS.has(element.localName.toLowerCase())
  );
}

function isSemanticGroup(element: Element): boolean {
  if (element.localName.toLowerCase() !== "g") return false;
  return Boolean(
    element.getAttribute("id") ||
    element.getAttribute("aria-label") ||
    element.getAttribute("data-name") ||
    element.getAttribute("data-whiteboard-selectable"),
  );
}

function textTargetFromPath(
  path: readonly EventTarget[],
  root: SVGSVGElement,
): SVGTextElement | null {
  for (const target of path) {
    if (target === root) break;
    if (
      isElement(target) &&
      target.namespaceURI === SVG_NAMESPACE &&
      target.localName.toLowerCase() === "text"
    ) {
      return target as SVGTextElement;
    }
  }
  return null;
}

/** Marquee candidates, using the same authored-group boundaries as hit testing. */
function selectionCandidates(root: Element): SVGGraphicsElement[] {
  const candidates: SVGGraphicsElement[] = [];
  collectSelectionCandidates(root, candidates);
  return candidates;
}

function collectSelectionCandidates(parent: Element, candidates: SVGGraphicsElement[]): void {
  for (const child of Array.from(parent.children)) {
    const name = child.localName.toLowerCase();
    if (NON_RENDERING_CONTAINERS.has(name)) continue;
    if (isSemanticGroup(child)) {
      candidates.push(child as SVGGraphicsElement);
    } else if (name === "g" || name === "a" || name === "svg") {
      collectSelectionCandidates(child, candidates);
    } else if (isSelectableElement(child)) {
      candidates.push(child as SVGGraphicsElement);
    }
  }
}
