import { describe, expect, test } from "bun:test";
import { terminalAttachSchema, terminalClientMessageSchema } from "./protocol";

describe("terminal protocol sizes", () => {
  test("clamps columns to 2–2,048 and rows to 1–2,048, matching Thrush", () => {
    expect(terminalAttachSchema.parse({ clientId: "tab", cols: "1", rows: "1" })).toEqual({
      clientId: "tab",
      cols: 2,
      rows: 1,
    });
    expect(terminalClientMessageSchema.parse({ type: "resize", cols: 1, rows: 3000 })).toEqual({
      type: "resize",
      cols: 2,
      rows: 2048,
    });
    expect(terminalClientMessageSchema.parse({ type: "resize", cols: 3000, rows: 1 })).toEqual({
      type: "resize",
      cols: 2048,
      rows: 1,
    });
    expect(
      terminalClientMessageSchema.safeParse({ type: "resize", cols: 0, rows: 10 }).success,
    ).toBe(false);
  });
});
