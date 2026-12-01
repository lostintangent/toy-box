import { expect, onTestFinished, spyOn, test } from "bun:test";
import * as inbox from "../../server";
import { invokeRoute } from "@/server/testFixtures";
import { Route } from "./inbox";

const receipt = { sessionId: "accepted-task" };

function acceptTask() {
  const dispatch = spyOn(inbox, "dispatchInboxTask").mockResolvedValue(receipt);
  onTestFinished(() => dispatch.mockRestore());
  return dispatch;
}

function post(init: RequestInit) {
  return invokeRoute(
    Route,
    new Request("http://toy-box.test/api/v1/inbox", { ...init, method: "POST" }),
  );
}

test("multipart uploads use the explicit prompt and convert images into attachments", async () => {
  const dispatch = acceptTask();
  const body = new FormData();
  body.set("prompt", "Summarize this");
  body.set("transcription", "Fallback transcription");
  body.append(
    "attachments",
    new File([new Uint8Array([0, 1, 2])], "page.png", { type: "image/png" }),
  );
  body.append(
    "attachments",
    new File([new Uint8Array([3, 4, 5])], "photo.jpg", { type: "image/jpeg" }),
  );
  const response = await post({ body });

  expect(dispatch).toHaveBeenCalledWith({
    message: {
      content: "Summarize this",
      attachments: [
        { mimeType: "image/png", base64: "AAEC" },
        { mimeType: "image/jpeg", base64: "AwQF" },
      ],
    },
  });
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual(receipt);
});

test("transcription-only submissions admit text without attachments", async () => {
  const dispatch = acceptTask();
  const body = new FormData();
  body.set("transcription", "Research this");
  await post({ body });

  expect(dispatch).toHaveBeenCalledWith({
    message: { content: "Research this", attachments: undefined },
  });
});
