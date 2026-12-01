import { expect, test } from "bun:test";
import type { SessionMessage } from "@sessions/model";
import type { Attachment } from "@/shared/attachments/model";
import { encodeSystemMessage } from "@sessions/model/systemMessages";
import { decodeInput, encodeInput } from "./messages";

test("images and system notifications round trip through native message content", () => {
  const attachments: Attachment[] = ["image/png", "image/jpeg", "image/gif", "image/webp"].map(
    (mimeType) => ({ mimeType, base64: Buffer.from("fixture").toString("base64") }),
  );
  const message: SessionMessage = {
    role: "user",
    clientId: "client",
    content: "Review these",
    attachments,
  };
  expect(decodeInput(encodeInput(message), "client", "time")).toEqual({
    type: "user_message",
    content: message.content,
    attachments,
    clientId: "client",
    timestamp: "time",
    rewindable: false,
  });
  const notification: SessionMessage = {
    role: "system",
    clientId: "edit",
    content: { label: "Edited note.md" },
    prompt: "Review note.md.",
  };
  expect(encodeInput(notification)).toEqual([
    { type: "text", text: encodeSystemMessage(notification.content) },
    { type: "text", text: notification.prompt },
  ]);
  expect(decodeInput(encodeInput(notification), "edit", "time")).toEqual({
    type: "system_message",
    content: notification.content,
    clientId: "edit",
    timestamp: "time",
  });
});

test("skill and local command invocations display as their slash command", () => {
  expect(
    decodeInput(
      "<command-message>plugin:skill</command-message>\n<command-name>/plugin:skill</command-name>\n<command-args>Make an app</command-args>",
    ),
  ).toMatchObject({
    type: "user_message",
    content: "/plugin:skill Make an app",
  });
  // A typed `/cost` replays, live and in history, as the command it runs.
  expect(
    decodeInput(
      "<command-name>/usage</command-name>\n            <command-message>usage</command-message>\n            <command-args></command-args>",
    ),
  ).toMatchObject({ type: "user_message", content: "/usage" });
});
