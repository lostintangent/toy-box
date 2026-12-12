import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PaletteList } from "./PaletteList";

test("a page whose sections a search emptied shows its empty message", () => {
  const markup = renderToStaticMarkup(
    <PaletteList
      id="palette"
      sections={[{ heading: "Sessions", matches: [] }]}
      selectedIndex={-1}
      empty="No results"
      onSelect={() => {}}
      onRun={() => {}}
    />,
  );

  expect(markup).toContain("No results");
  expect(markup).not.toContain("Sessions");
});
