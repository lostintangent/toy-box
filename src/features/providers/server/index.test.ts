import { afterEach, beforeEach, expect, mock, onTestFinished, spyOn, test } from "bun:test";
import { copilotProvider } from "./copilot/provider";
import { codexProvider } from "./codex/provider";
import { claudeProvider } from "./claude/provider";
import * as cli from "./cli";
import type { Model } from "../model";
import * as workspaceSettings from "@workspace/server/state/settings";
import { DEFAULT_SETTINGS } from "@workspace/model/config/settings";
import { subscribeWorkspaceEvents } from "@workspace/server/events";
import {
  getProviderCatalog,
  getProviderSubscription,
  listModels,
  listProviders,
  listSessions,
  readSession,
  sessionProviders,
  stopProviders,
  updateProvider,
} from "./index";

const MODEL: Model = { id: "model", name: "Available model", provider: "codex" };

beforeEach(() => {
  spyOn(workspaceSettings, "getSettings").mockResolvedValue({
    ...DEFAULT_SETTINGS,
    disabledProviders: [],
  });
  spyOn(cli, "isInstalled").mockReturnValue(false);
  for (const provider of sessionProviders) {
    spyOn(provider, "isSignedIn").mockResolvedValue(true);
    spyOn(provider, "stop").mockResolvedValue();
  }
});
afterEach(async () => {
  await stopProviders();
  mock.restore();
});

test("no installed providers returns empty catalogs without starting a provider", async () => {
  const readers = sessionProviders.flatMap((provider) => [
    spyOn(provider, "listModels"),
    spyOn(provider, "listSessions"),
  ]);
  expect(await listModels()).toEqual([]);
  expect(await listSessions()).toEqual([]);
  expect((await getProviderCatalog()).providers).toEqual(
    sessionProviders.map(({ id, name }) => ({ id, name, status: "unavailable" })),
  );
  for (const reader of readers) expect(reader).not.toHaveBeenCalled();
});

test("an uninstalled provider's subscription and update are refused without starting it", async () => {
  const subscription = spyOn(claudeProvider, "readSubscription");
  const update = spyOn(cli, "updateProvider");
  const refusal = `${claudeProvider.name} isn't installed.`;

  await expect(getProviderSubscription("claude")).rejects.toThrow(refusal);
  await expect(updateProvider("claude")).rejects.toThrow(refusal);
  expect(subscription).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
});

test("provider rows carry installed versions and enablement", async () => {
  spyOn(cli, "isInstalled").mockImplementation((id) => id !== "claude");
  spyOn(cli, "readVersion").mockImplementation(async (id) => {
    if (id === "codex") throw new Error("unreadable");
    return "1.0.0";
  });
  spyOn(workspaceSettings, "getSettings").mockResolvedValue({
    ...DEFAULT_SETTINGS,
    disabledProviders: ["codex"],
  });
  expect(await listProviders()).toEqual([
    { id: "copilot", name: copilotProvider.name, status: "ready", version: "1.0.0", enabled: true },
    { id: "codex", name: codexProvider.name, status: "ready", version: undefined, enabled: false },
    {
      id: "claude",
      name: claudeProvider.name,
      status: "unavailable",
      version: undefined,
      enabled: false,
    },
  ]);
});

test("failed discovery reports its error without retrying until an update rediscovers it", async () => {
  spyOn(console, "error").mockImplementation(() => {});
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "codex");
  spyOn(cli, "updateProvider").mockResolvedValue({ version: "1.1.0", updated: false });
  const read = spyOn(codexProvider, "listModels")
    .mockRejectedValueOnce(new Error("SDK protocol version mismatch"))
    .mockResolvedValue([MODEL]);
  const events = mock();
  onTestFinished(subscribeWorkspaceEvents(events));
  const codex = { id: "codex", name: codexProvider.name };

  expect(await listModels()).toEqual([]);
  expect(await listModels()).toEqual([]);
  expect(await getProviderCatalog()).toMatchObject({
    models: [],
    providers: expect.arrayContaining([
      { ...codex, status: "failed", error: "SDK protocol version mismatch" },
    ]),
  });
  expect(read).toHaveBeenCalledTimes(1);
  expect(events.mock.calls).toEqual([[{ type: "providers.changed" }]]);

  await updateProvider("codex");
  expect(await getProviderCatalog()).toMatchObject({
    models: [{ ...MODEL, providerName: codexProvider.name }],
    providers: expect.arrayContaining([{ ...codex, status: "ready" }]),
  });
});

test("catalog reads don't wait for discovery, which broadcasts once it completes", async () => {
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "codex");
  const discovery = Promise.withResolvers<Model[]>();
  spyOn(codexProvider, "listModels").mockReturnValue(discovery.promise);
  const events = mock();
  onTestFinished(subscribeWorkspaceEvents(events));
  expect(await getProviderCatalog()).toMatchObject({
    models: [],
    providers: expect.arrayContaining([{ id: "codex", name: codexProvider.name, status: "ready" }]),
  });
  expect(events).not.toHaveBeenCalled();

  discovery.resolve([MODEL]);
  await listModels();
  expect(events.mock.calls).toEqual([[{ type: "providers.changed" }]]);
  expect((await getProviderCatalog()).models).toEqual([
    { ...MODEL, providerName: codexProvider.name },
  ]);
});

test("a signed-out provider keeps its sessions but contributes no models", async () => {
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "codex");
  spyOn(codexProvider, "isSignedIn").mockResolvedValue(false);
  const models = spyOn(codexProvider, "listModels");
  spyOn(codexProvider, "listSessions").mockResolvedValue([
    { nativeId: "history", createdAt: new Date(0), updatedAt: new Date(0) },
  ]);
  expect(await listModels()).toEqual([]);
  expect(await getProviderCatalog()).toEqual({
    providers: sessionProviders.map(({ id, name }) => ({
      id,
      name,
      status: id === "codex" ? "signedOut" : "unavailable",
    })),
    models: [],
  });
  expect((await listSessions()).map(({ nativeId }) => nativeId)).toEqual(["history"]);
  expect(models).not.toHaveBeenCalled();
});

test("an unavailable provider does not suppress the other provider's catalog", async () => {
  spyOn(console, "error").mockImplementation(() => {});
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "copilot" || id === "codex");
  spyOn(copilotProvider, "listModels").mockRejectedValue(new Error("Please authenticate"));
  spyOn(codexProvider, "listModels").mockResolvedValue([
    { id: "model", name: "Model", provider: "codex" },
  ]);
  expect((await listModels()).map((model) => model.provider)).toEqual(["codex"]);
});

test("a session read names its provider, and an unavailable or failing provider reads none", async () => {
  spyOn(console, "error").mockImplementation(() => {});
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "codex");
  const session = { nativeId: "native", createdAt: new Date(0), updatedAt: new Date(0) };
  const read = spyOn(codexProvider, "readSession").mockResolvedValueOnce(session);
  const unavailable = spyOn(copilotProvider, "readSession");

  expect(await readSession("codex", "native")).toEqual({ ...session, providerId: "codex" });
  expect(await readSession("copilot", "native")).toBeUndefined();
  expect(unavailable).not.toHaveBeenCalled();

  read.mockRejectedValueOnce(new Error("Codex stopped"));
  expect(await readSession("codex", "native")).toBeUndefined();
});

test("concurrent discovery is shared and later reads reuse the cached catalog", async () => {
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "codex");
  const discovery = Promise.withResolvers<Model[]>();
  const read = spyOn(codexProvider, "listModels").mockReturnValue(discovery.promise);
  const first = listModels();
  const concurrent = listModels();
  discovery.resolve([MODEL]);
  const expected = [{ ...MODEL, providerName: codexProvider.name }];
  expect(await Promise.all([first, concurrent])).toEqual([expected, expected]);
  expect(await listModels()).toEqual(expected);
  expect(read).toHaveBeenCalledTimes(1);
});

test("enablement gates discovery and toggling reuses each provider's model cache", async () => {
  const disabledProviders = ["claude"];
  spyOn(workspaceSettings, "getSettings").mockImplementation(async () => ({
    ...DEFAULT_SETTINGS,
    disabledProviders,
  }));
  spyOn(cli, "isInstalled").mockReturnValue(true);
  const readers = sessionProviders.map((provider) => ({
    models: spyOn(provider, "listModels").mockResolvedValue([{ ...MODEL, provider: provider.id }]),
    sessions: spyOn(provider, "listSessions").mockResolvedValue([
      {
        nativeId: provider.id,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      },
    ]),
  }));
  expect((await listModels()).map(({ provider }) => provider)).toEqual(["copilot", "codex"]);
  expect((await listSessions()).map(({ providerId }) => providerId)).toEqual(["copilot", "codex"]);
  expect(readers[2]!.models).not.toHaveBeenCalled();
  expect(readers[2]!.sessions).not.toHaveBeenCalled();

  disabledProviders.push("copilot", "codex");
  expect(await listModels()).toEqual([]);
  expect(await listSessions()).toEqual([]);
  disabledProviders.length = 0;
  expect((await listModels()).map(({ provider }) => provider)).toEqual([
    "copilot",
    "codex",
    "claude",
  ]);
  for (const reader of readers) expect(reader.models).toHaveBeenCalledTimes(1);
});

test("provider shutdown clears the model catalog", async () => {
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "codex");
  const read = spyOn(codexProvider, "listModels").mockResolvedValue([MODEL]);
  await listModels();
  await stopProviders();
  await listModels();
  expect(read).toHaveBeenCalledTimes(2);
});

test.each([true, false])(
  "successful update checks refresh only that provider's models (version changed: %s)",
  async (updated) => {
    spyOn(cli, "isInstalled").mockImplementation((id) => id === "copilot" || id === "codex");
    const copilotModels = spyOn(copilotProvider, "listModels").mockResolvedValue([
      { ...MODEL, provider: "copilot" },
    ]);
    const codexModels = spyOn(codexProvider, "listModels")
      .mockResolvedValueOnce([MODEL])
      .mockResolvedValue([{ ...MODEL, id: "new-model" }]);
    await listModels();
    const result = { version: "1.1.0", updated };
    spyOn(cli, "updateProvider").mockResolvedValue(result);
    const stop = spyOn(codexProvider, "stop");
    const events = mock();
    onTestFinished(subscribeWorkspaceEvents(events));

    expect(await updateProvider("codex")).toEqual(result);
    expect(events.mock.calls).toEqual([[{ type: "providers.changed" }]]);
    expect((await listModels()).map(({ id }) => id)).toEqual(["model", "new-model"]);
    expect(copilotModels).toHaveBeenCalledTimes(1);
    expect(codexModels).toHaveBeenCalledTimes(2);
    expect(stop).not.toHaveBeenCalled();
  },
);

test("an update waits only for its own provider's rediscovery", async () => {
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "copilot" || id === "codex");
  const copilotDiscovery = Promise.withResolvers<Model[]>();
  spyOn(copilotProvider, "listModels").mockReturnValue(copilotDiscovery.promise);
  spyOn(codexProvider, "listModels").mockResolvedValue([MODEL]);
  spyOn(cli, "updateProvider").mockResolvedValue({ version: "1.1.0", updated: true });

  expect(await updateProvider("codex")).toEqual({ version: "1.1.0", updated: true });
  expect((await getProviderCatalog()).models).toEqual([
    { ...MODEL, providerName: codexProvider.name },
  ]);
  copilotDiscovery.resolve([]);
});

test("failed updates retain the cached catalog without notifying clients", async () => {
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "codex");
  const read = spyOn(codexProvider, "listModels").mockResolvedValue([MODEL]);
  const catalog = await listModels();
  spyOn(cli, "updateProvider").mockRejectedValue(new Error("Update failed"));
  const events = mock();
  onTestFinished(subscribeWorkspaceEvents(events));

  await expect(updateProvider("codex")).rejects.toThrow("Update failed");
  expect(await listModels()).toEqual(catalog);
  expect(read).toHaveBeenCalledTimes(1);
  expect(events).not.toHaveBeenCalled();
});
