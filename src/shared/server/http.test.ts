import { expect, onTestFinished, spyOn, test } from "bun:test";
import { z } from "zod";
import { NotFoundError, readInput, RefusalError, respond } from "./http";

test("a value answers as uncached JSON", async () => {
  const answer = await respond("read the server", async () => ({ name: "Studio" }));

  expect(answer.status).toBe(200);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  expect(await answer.json()).toEqual({ name: "Studio" });
});

test("nothing answers 204", async () => {
  expect((await respond("mark it read", async () => {})).status).toBe(204);
});

test("a refusal answers in its own words, with 404 for a missing thing and 422 otherwise", async () => {
  const missing = await respond("read the channel", async () => {
    throw new NotFoundError("Channel");
  });
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ error: "Channel not found." });

  const refused = await respond("restart the server", async () => {
    throw new RefusalError("No package manager owns this install.");
  });
  expect(refused.status).toBe(422);
  expect(await refused.json()).toEqual({ error: "No package manager owns this install." });
});

test("a refusal from another bundle's copy of this module answers the same", async () => {
  // A built server loads this module once per bundle, and either copy can throw what the other answers.
  const specifier = "./http.ts?another-bundle";
  const copy: typeof import("./http") = await import(specifier);

  const missing = await respond("read the screen", async () => {
    throw new copy.NotFoundError("Screen");
  });
  expect(missing.status).toBe(404);

  const refused = await respond("list screens", async () => {
    throw new copy.RefusalError("Screens need an Apple silicon Mac.");
  });
  expect(refused.status).toBe(422);
});

test("any other failure answers a generic 500 naming the action", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());

  const failed = await respond("read the server", async () => {
    throw new Error("The disk is full.");
  });
  expect(failed.status).toBe(500);
  expect(await failed.json()).toEqual({ error: "Unable to read the server." });
});

const messageSchema = z.object({ channelId: z.string(), text: z.string() });

function post(body: string, type = "application/json") {
  return new Request("http://toy-box.test/", {
    method: "POST",
    headers: { "content-type": type },
    body,
  });
}

function readMessage(request: Request) {
  return respond("post the message", () =>
    readInput(request, messageSchema, { channelId: "channel-1" }),
  );
}

test("a command's identities come from its route, never its body", async () => {
  const accepted = await readMessage(post(JSON.stringify({ text: "Hi" })));
  expect(await accepted.json()).toEqual({ channelId: "channel-1", text: "Hi" });

  const redirected = await readMessage(
    post(JSON.stringify({ channelId: "channel-2", text: "Hi" })),
  );
  expect(redirected.status).toBe(400);
});

test("a command body must be a JSON object its schema accepts", async () => {
  const invalid = [
    post("{"),
    post("[]"),
    post("{}"),
    post(JSON.stringify({ text: "Hi" }), "text/plain"),
  ];

  for (const request of invalid) {
    const answer = await readMessage(request);
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({ error: "Invalid request." });
  }
});
