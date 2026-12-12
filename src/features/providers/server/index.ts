import {
  isProviderEnabled,
  normalizeModelConfiguration,
  type Model,
  type Provider,
} from "@providers/model";
import { getSettings } from "@workspace/server/state/settings";
import { broadcast } from "@workspace/server/events";
import { NotFoundError, RefusalError } from "@/shared/server/http";
import { sharedMap } from "@/shared/server/processState";
import type { SessionProvider } from "./provider";
import * as cli from "./cli";
import { copilotProvider } from "./copilot/provider";
import { codexProvider } from "./codex/provider";
import { claudeProvider } from "./claude/provider";

export const sessionProviders: readonly SessionProvider[] = [
  copilotProvider,
  codexProvider,
  claudeProvider,
];

type Discovery = { status: Provider["status"]; error?: string; models: Model[] };
const discoveryByProvider = sharedMap<Promise<Discovery>>("provider-discovery");

export function getSessionProvider(id: string): SessionProvider {
  const provider = sessionProviders.find((candidate) => candidate.id === id);
  if (!provider) throw new NotFoundError("Provider");
  return provider;
}

/** Installed CLI versions. A provider whose version cannot be read is present with no value. */
export async function getProviderVersions(): Promise<Record<string, string | undefined>> {
  return Object.fromEntries(
    await Promise.all(
      sessionProviders
        .filter(({ id }) => cli.isInstalled(id))
        .map(async ({ id }) => [id, await cli.readVersion(id).catch(() => undefined)]),
    ),
  );
}

/** Catalog rows with each installed CLI's version and whether the owner has it enabled. */
export async function listProviders() {
  const [{ providers }, versions, { disabledProviders }] = await Promise.all([
    getProviderCatalog(),
    getProviderVersions(),
    getSettings(),
  ]);
  return providers.map((provider) => ({
    ...provider,
    version: versions[provider.id],
    enabled: isProviderEnabled(provider.id, provider.status !== "unavailable", disabledProviders),
  }));
}

/** Reads what discovery knows now, so a provider still being discovered is ready without models. */
export async function getProviderCatalog() {
  const enabled = await enabledProviders();
  const providers: Provider[] = [];
  const models: Model[] = [];
  for (const provider of sessionProviders) {
    // Disabled providers aren't started just to check their account.
    const peeked = enabled.includes(provider) ? Bun.peek(discover(provider)) : undefined;
    const discovery = peeked instanceof Promise ? undefined : peeked;
    providers.push({
      id: provider.id,
      name: provider.name,
      status: discovery?.status ?? (cli.isInstalled(provider.id) ? "ready" : "unavailable"),
      error: discovery?.error,
    });
    models.push(...(discovery?.models ?? []));
  }
  return { providers, models };
}

export async function getModelChoices(provider?: string) {
  const [models, { defaultModel }] = await Promise.all([listModels(), getSettings()]);
  const workspaceDefault =
    models.length > 0 ? normalizeModelConfiguration(models, defaultModel) : null;
  return {
    models: provider ? models.filter((model) => model.provider === provider) : models,
    defaultModel: !provider || workspaceDefault?.provider === provider ? workspaceDefault : null,
  };
}

export async function listModels(): Promise<Model[]> {
  const discoveries = await Promise.all((await enabledProviders()).map(discover));
  return discoveries.flatMap((discovery) => discovery.models);
}

/** An account without a subscription reads as null, which JSON and query data can carry. */
export async function getProviderSubscription(providerId: string) {
  return (await getInstalledProvider(providerId).readSubscription()) ?? null;
}

export async function updateProvider(providerId: string) {
  const provider = getInstalledProvider(providerId);
  const result = await cli.updateProvider(provider.id);
  // Refresh even when unchanged: the CLI may have been upgraded outside Toy Box. Waiting makes
  // discovery's broadcast the one hint, so no client refetches mid-rediscovery.
  discoveryByProvider.delete(provider.id);
  if ((await enabledProviders()).includes(provider)) await discover(provider);
  return result;
}

/** Discovery settles once until Update or shutdown, so a failure stays visible instead of retrying. */
function discover(provider: SessionProvider): Promise<Discovery> {
  const cached = discoveryByProvider.get(provider.id);
  if (cached) return cached;

  const discovery = (async (): Promise<Discovery> => {
    const signedIn = await provider.isSignedIn();
    const models = signedIn ? await provider.listModels() : [];
    return {
      status: signedIn ? "ready" : "signedOut",
      models: models.map((model) => ({ ...model, providerName: provider.name })),
    };
  })()
    .catch((error): Discovery => {
      console.error(`Unable to discover ${provider.name}:`, error);
      const message = error instanceof Error ? error.message : String(error);
      return { status: "failed", error: message, models: [] };
    })
    // Catalog reads don't wait, so this is their hint. They only read the cache, so it can't loop.
    .finally(() => broadcast({ type: "providers.changed" }));
  discoveryByProvider.set(provider.id, discovery);
  return discovery;
}

/** Native sessions keep their native IDs; Sessions maps them to public IDs. */
export async function listSessions(limit?: number) {
  const providers = await enabledProviders();
  const results = await Promise.allSettled(
    providers.map((provider) => provider.listSessions(limit)),
  );
  return results.flatMap((result, index) => {
    const provider = providers[index]!;
    if (result.status === "fulfilled") {
      return result.value.map((session) => ({ ...session, providerId: provider.id }));
    }
    console.error(`Unable to list ${provider.name} sessions:`, result.reason);
    return [];
  });
}

/** A disabled provider or failed read has no session to report. */
export async function readSession(providerId: string, nativeId: string) {
  const provider = (await enabledProviders()).find(({ id }) => id === providerId);
  const session = await provider?.readSession(nativeId).catch((error) => {
    console.error(`Unable to read ${providerId} session ${nativeId}:`, error);
    return undefined;
  });
  return session && { ...session, providerId };
}

export async function stopProviders(): Promise<void> {
  discoveryByProvider.clear();
  await Promise.allSettled(sessionProviders.map((provider) => provider.stop()));
}

/** Refuses a provider whose CLI isn't installed rather than trying to start it. */
function getInstalledProvider(providerId: string) {
  const provider = getSessionProvider(providerId);
  if (!cli.isInstalled(provider.id)) throw new RefusalError(`${provider.name} isn't installed.`);
  return provider;
}

/** Installed providers the owner hasn't disabled. */
async function enabledProviders(): Promise<SessionProvider[]> {
  const { disabledProviders } = await getSettings();
  return sessionProviders.filter(({ id }) =>
    isProviderEnabled(id, cli.isInstalled(id), disabledProviders),
  );
}
