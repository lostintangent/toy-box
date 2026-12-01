# Whiteboard

The whiteboard presents standard SVG as a native, browser-rendered drawing with a transient editor layered around it. The parsed SVG DOM is the authoritative document. Nothing translates it into a scene graph, so any SVG an agent writes is editable, and what the editor saves is ordinary SVG that any other tool can read.

## Where it ends

The feature is host-neutral and imports no other application feature. Its public contract is `Whiteboard`'s props: current content, editability, a relative-resource base, a content-change callback, and an optional render callback that projects semantic actions. The host decides how content persists and where those actions appear. The only host today is the Files `.svg` kind ([`../files/components/editor/kinds/svg/`](../files/components/editor/kinds/svg/)), which maps file content, mode, saving, and the serve base into that contract and renders the actions in pane chrome.

Inside, responsibility splits three ways:

- `document/` owns durable meaning: parsing and validation, the one live native SVG tree, node construction and mutation, reversible history entries, serialization, and publishing changed source.
- The editor store owns everything transient: read-only policy, viewport, tool and style defaults, selection, the active gesture, and history. It is one TanStack store per mount and exposes the editor's semantic actions.
- `editor/Editor` composes them into the drawing, selection, navigation, keyboard, image, and toolbar layers.

A detail that matters only while one pointer is captured stays in that gesture's controller rather than in React or the store.

## How a document unfolds

1. `Whiteboard` creates one `SvgDocument` and one store per mount. The host's pane identity decides when it remounts, while an editability change updates the mounted editor.
2. New content from the host loads into a fresh native root, which clears selection, gestures, and history and refits a fitted viewport. Content the editor published itself comes back as an echo and isn't reloaded.
3. `DocumentLayer` mounts that root in a shadow host sized to the authored page and navigates by transforming the host, so the SVG's own coordinates never change.
4. On pointer-down, only the effective tool's gesture source may claim the pointer, and the controller it returns owns that pointer until commit or cancellation. The live DOM changes throughout, so the edit shows immediately. Committing records one history entry and publishes the serialized source through the host callback. Cancelling reverts the provisional changes.

## Invariants

- The native SVG DOM is the only document. Don't introduce a parallel shape model.
- Durable SVG semantics live in `document/`, and transient interaction state lives in the store.
- Loading a different document clears every DOM-backed transient value.
- Every committed mutation pairs with one reversible history entry and one source publication.
- One controller owns an accepted pointer through completion.
- Navigation stays outside the authored SVG. Never rewrite its `viewBox` to navigate, and never let selection chrome, the grid, tools, viewport, history, or the runtime resource base reach the saved file.
- Gestures run at pointer rate, so components subscribe only to the store slices they render, and event-time commands read current state directly.

## Changing it safely

The saved output is the user's file. A change to serialization or node construction must keep producing valid, standalone SVG that reopens with no editor-specific reconstruction. When the host needs a new capability, add it to the props or the projected actions rather than importing the host.
