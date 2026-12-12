import { describe, expect, onTestFinished, test } from "bun:test";
import { getOrCreateClientId } from "./clientId";

/** A tab's sessionStorage, as far as the client ID uses it. */
type TabStorage = Pick<Storage, "getItem" | "setItem">;

function memoryStorage(): TabStorage {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
  };
}

function installWindow(sessionStorage: TabStorage | null) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const window = sessionStorage ? { sessionStorage } : undefined;
  Object.defineProperty(globalThis, "window", {
    value: window,
    configurable: true,
    writable: true,
  });
  onTestFinished(() => {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete (globalThis as { window?: unknown }).window;
  });
}

describe("getOrCreateClientId", () => {
  describe("common scenarios", () => {
    test("reuses the same id for repeated calls in one tab session", () => {
      const storage = memoryStorage();
      installWindow(storage);

      const firstId = getOrCreateClientId();
      const secondId = getOrCreateClientId();

      expect(secondId).toBe(firstId);
      expect(storage.getItem("toybox_client_id")).toBe(firstId);
    });
  });

  describe("multi-tab scenarios", () => {
    test("isolates IDs across independent tab sessionStorage instances", () => {
      const tabAStorage = memoryStorage();
      const tabBStorage = memoryStorage();

      installWindow(tabAStorage);
      const tabAId = getOrCreateClientId();

      installWindow(tabBStorage);
      const tabBId = getOrCreateClientId();

      installWindow(tabAStorage);
      const tabAIdAfterSwitch = getOrCreateClientId();

      expect(tabAIdAfterSwitch).toBe(tabAId);
      expect(tabBId).not.toBe(tabAId);
    });
  });

  describe("edge cases", () => {
    test("falls back to an in-memory ID when sessionStorage is unavailable", () => {
      installWindow(null);

      const firstId = getOrCreateClientId();
      const secondId = getOrCreateClientId();

      expect(secondId).toBe(firstId);
      expect(firstId.length).toBeGreaterThan(0);
    });
  });
});
