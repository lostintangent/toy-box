// Preloaded ahead of the launcher by `index.test.ts`. It stands in for a terminal, the browser and
// Nitro, and reports the browser it opens and the command line a restart would run.

import { plugin } from "bun";
import { getProcessValue } from "../shared/server/processState";

const report = (line: object) => console.log(JSON.stringify(line));

process.stdout.isTTY = true;
process.execve = (_command, args) => report({ relaunch: args!.slice(1) }) as never;

plugin({
  name: "launch",
  setup(build) {
    build.module("open", () => ({
      loader: "object",
      exports: { default: async (url: string) => report({ open: url }) },
    }));
    build.onResolve({ filter: /\.output\/server\/index\.mjs$/ }, () => ({
      path: "nitro",
      namespace: "launch",
    }));
    // Nitro restarts through the relaunch the launcher registered before loading it.
    build.onLoad({ filter: /^nitro$/, namespace: "launch" }, () => {
      getProcessValue<(command: string) => void>("relaunch", () => () => {})("toy-box");
      return { loader: "object", exports: {} };
    });
  },
});
