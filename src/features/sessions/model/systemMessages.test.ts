import { describe, expect, test } from "bun:test";
import { decodeSystemMessage, encodeSystemMessage } from "./systemMessages";

describe("Session system messages", () => {
  test("round-trips every display field through history", () => {
    const message = {
      label: "Edited résumé 🍣.md",
      body: "Which build has the fix?\n\n- iOS",
    } as const;
    expect(decodeSystemMessage(encodeSystemMessage(message))).toEqual(message);
    expect(decodeSystemMessage(encodeSystemMessage({ label: "Routine" }))).toEqual({
      label: "Routine",
    });
  });

  test("rejects ordinary, malformed, earlier, and model-facing content", () => {
    for (const content of [
      "hello",
      "toybox-system:{bad}",
      'toybox-system:{"label":""}',
      'toybox-system:{"type":"channel_message","senderName":"Scout"}',
      'toybox-system:{"label":"Routine","prompt":"Do it"}',
    ])
      expect(decodeSystemMessage(content)).toBeUndefined();
  });
});
