import { expect, test } from "bun:test";
import { join } from "node:path";

/** Runs the launcher in a terminal, with the browser and Nitro faked by `testFixtures.ts`. */
async function launch(...args: string[]) {
  const fixture = join(import.meta.dir, "testFixtures.ts");
  const launcher = join(import.meta.dir, "index.ts");
  const lines = (await Bun.$`${process.execPath} --preload ${fixture} ${launcher} ${args}`.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { open?: string; relaunch?: string[] });
  return {
    opened: lines.some((line) => line.open),
    relaunch: lines.find((line) => line.relaunch)!.relaunch!,
  };
}

test("opens the browser on an interactive launch, unless told not to or restarting", async () => {
  const launched = await launch();
  expect(launched.opened).toBe(true);
  expect((await launch("--no-open")).opened).toBe(false);
  expect((await launch(...launched.relaunch)).opened).toBe(false);
});
