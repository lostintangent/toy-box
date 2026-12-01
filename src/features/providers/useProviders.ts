import { useQuery } from "@tanstack/react-query";
import { useUpdateWorkspaceSetting, useWorkspaceSelector } from "@workspace/hooks/state";
import { isProviderEnabled } from "./model";
import { providerQueries } from "./queries";

/** Status is discovered, and the owner's settings decide which installed providers are enabled. */
export function useProviders() {
  const { data } = useQuery(providerQueries.catalog());
  const disabledProviders = useWorkspaceSelector(
    (workspace) => workspace.settings.disabledProviders,
  );
  const updateSetting = useUpdateWorkspaceSetting();

  function setEnabled(id: string, enabled: boolean): void {
    updateSetting(
      "disabledProviders",
      enabled
        ? disabledProviders.filter((provider) => provider !== id)
        : [...disabledProviders, id],
    );
  }

  return {
    providers: (data?.providers ?? []).map((provider) => ({
      ...provider,
      enabled: isProviderEnabled(provider.id, provider.status !== "unavailable", disabledProviders),
    })),
    hasModels: (data?.models.length ?? 0) > 0,
    setEnabled,
  };
}
