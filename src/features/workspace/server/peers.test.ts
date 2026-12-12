import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, onTestFinished, test } from "bun:test";
import { findPeerServer, getPeerServers, listPeers } from "./peers";
import { servePeer, setPeers, toyBoxServer } from "./testFixtures";

/** Puts a `tailscale` on PATH for one test, which answers `status` with the given status only when
 *  told to act as the CLI, as the app's own binary does. */
async function useTailscale(status: unknown) {
  const dir = await mkdtemp(join(tmpdir(), "tailscale-"));
  const cli = join(dir, "tailscale");
  await Bun.write(join(dir, "status.json"), JSON.stringify(status));
  await Bun.write(
    cli,
    `#!/bin/sh\n[ "$TAILSCALE_BE_CLI" = 1 ] && exec cat "${dir}/status.json"\necho "The Tailscale GUI failed to start."\n`,
  );
  await chmod(cli, 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${path}`;
  onTestFinished(async () => {
    process.env.PATH = path;
    await rm(dir, { recursive: true });
  });
}

test("the peers are the owner's other devices online on its tailnet, whatever they run", async () => {
  const peer = (DNSName: string, { OS = "macOS", Online = true, UserID = 7 } = {}) => ({
    DNSName,
    OS,
    Online,
    UserID,
  });
  await useTailscale({
    Self: { UserID: 7 },
    Peer: {
      studio: peer("studio.tail1.ts.net."),
      asleep: peer("asleep.tail1.ts.net.", { Online: false }),
      phone: peer("iphone.tail1.ts.net.", { OS: "iOS" }),
      friend: peer("friend.tail1.ts.net.", { UserID: 8 }),
    },
  });

  expect(await listPeers()).toEqual(["https://iphone.tail1.ts.net", "https://studio.tail1.ts.net"]);
});

test("lists only the peers that answer as Toy Box servers, with their names and releases", async () => {
  const studio = servePeer(toyBoxServer("Studio"));
  const other = servePeer(() => new Response("Not found", { status: 404 }));
  setPeers(studio.href, other.href, "http://127.0.0.1:1");

  expect(await getPeerServers()).toEqual([
    { origin: studio.origin, name: "Studio", version: "0.4.0", installedVersion: null },
  ]);
});

test("a server is found by its name, and an unknown name lists the servers that answered", async () => {
  const studio = servePeer(toyBoxServer("Studio"));
  setPeers(studio.href, "http://127.0.0.1:1");

  expect(await findPeerServer("Studio")).toMatchObject({ origin: studio.origin });
  await expect(findPeerServer("Attic")).rejects.toThrow(
    'No server named "Attic" answered. Servers that did: "Studio".',
  );
});
