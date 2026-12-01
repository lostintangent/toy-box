#!/usr/bin/env bun

import { defineCommand, runMain } from "citty";
import open from "open";

import { version } from "../../package.json";
import { getProcessValue } from "../shared/server/processState";

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await Bun.file(path).stat()).isDirectory();
  } catch {
    return false;
  }
}

const main = defineCommand({
  meta: {
    name: "Toy Box",
    version,
    description: "Self-hosted agent server for Codex and GitHub Copilot",
  },
  args: {
    cwd: {
      type: "positional",
      required: false,
      description: "Working directory to start the server in",
    },
    port: {
      type: "string",
      alias: "p",
      default: "3000",
      description: "Port to listen on",
    },
    host: {
      type: "string",
      alias: "H",
      default: "127.0.0.1",
      description: "Host to bind to",
    },
    "no-open": {
      type: "boolean",
      default: false,
      description: "Don't open the browser automatically",
    },
  },
  async run({ args }) {
    process.env.NODE_ENV = "production";

    // Loopback by default, so only this machine reaches the server directly, and phones and peers
    // come through `tailscale serve`. `--host 0.0.0.0` opts into direct LAN access.
    process.env.NITRO_PORT = args.port;
    process.env.NITRO_HOST = args.host;

    // The compiled binary is sometimes invoked as a subprocess by SDK internals
    // with a file path in argv[2]. Only treat positional cwd as valid when it's a directory.
    if (args.cwd && (await isDirectory(args.cwd))) {
      process.chdir(args.cwd);
    }

    // Lets the server restart into another release of this command, with this run's flags.
    // Replacing this process keeps its ID, terminal, working directory and environment, so no
    // supervisor has to bring it back.
    const flags = ["--port", args.port, "--host", args.host, "--no-open"];
    const relaunch = (command: string) => process.execve!(command, [command, ...flags]);
    getProcessValue("relaunch", () => relaunch);

    // Start the Nitro server.
    // @ts-expect-error - built output has no types
    await import("../../.output/server/index.mjs");

    const shouldOpenBrowser = args["no-open"] === false && process.stdout.isTTY;
    if (shouldOpenBrowser) {
      void open(`http://localhost:${args.port}`).catch((error) => {
        console.error("Unable to open browser:", error);
      });
    }
  },
});

await runMain(main);
