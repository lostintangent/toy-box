import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BriefEditor } from "./BriefEditor";
import { serializeBrief } from "./model";
import { flowExhibit, groundedFixture } from "./model/testFixtures";

function render(...contents: string[]) {
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      contents.map((content, index) =>
        createElement(BriefEditor, {
          key: index,
          content,
          revision: 1,
          compact: false,
          readOnly: false,
          pendingActions: [],
          ownerActive: false,
          onContentChange: () => {},
        }),
      ),
    ),
  );
}

test("two briefs that share section IDs keep their section elements apart", () => {
  const content = serializeBrief(groundedFixture());
  const ids = [...render(content, content).matchAll(/<section[^>]* id="([^"]+)"/g)].map(
    ([, id]) => id,
  );

  expect(ids.length).toBeGreaterThan(2);
  expect(new Set(ids).size).toBe(ids.length);
});

test("a flow node without an entity isn't shown as selected when nothing is", () => {
  const document = groundedFixture();
  const flow = flowExhibit(document, "shared-rendering-flow");
  flow.nodes.push({ id: "local", title: "Local step" });
  flow.connections.push({ id: "to-local", from: "block", to: "local", label: "Then" });
  flow.paths[1]!.connectionIds.push("to-local");
  const markup = render(serializeBrief(document));

  expect(markup).toContain('data-flow-node="local"');
  expect(markup).not.toContain("aria-current");
});
