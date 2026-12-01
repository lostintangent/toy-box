import { expect, onTestFinished, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServeResponse } from "./$scope/$";

async function servedFile(name: string, contents: string) {
  const directory = await mkdtemp(join(tmpdir(), "toy-box-serve-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, name);
  await Bun.write(path, contents);
  const url = `http://toy-box.test/api/serve/machine/${name}`;
  return {
    path,
    get: (headers?: HeadersInit) =>
      createServeResponse({ scope: "machine", _splat: path }, new Request(url, { headers })),
  };
}

test("revalidates unchanged files and serves changed bytes", async () => {
  const file = await servedFile("image.svg", "first");
  const initial = await file.get();
  const etag = initial.headers.get("ETag")!;
  expect(initial.headers.get("Cache-Control")).toBe("private, no-cache");
  expect(await initial.text()).toBe("first");

  expect((await file.get({ "If-None-Match": etag })).status).toBe(304);

  await Bun.write(file.path, "changed");
  expect(await (await file.get({ "If-None-Match": etag })).text()).toBe("changed");
});

test("serves lengths and byte ranges so browsers can stream and seek video", async () => {
  const file = await servedFile("flow.webm", "0123456789");
  const range = (bytes: string) => file.get({ Range: `bytes=${bytes}` });

  expect((await file.get()).headers.get("Content-Length")).toBe("10");

  const partial = await range("2-5");
  expect(partial.status).toBe(206);
  expect(partial.headers.get("Content-Range")).toBe("bytes 2-5/10");
  expect(await partial.text()).toBe("2345");
  expect(await (await range("7-")).text()).toBe("789");

  const outOfRange = await range("10-");
  expect(outOfRange.status).toBe(200);
  expect(await outOfRange.text()).toBe("0123456789");
});
