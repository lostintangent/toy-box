import { providerQueries } from "@providers/queries";
import { sessionQueries } from "@sessions/queries";
import { isSettingEqual } from "./model/config/settings";
import { workspaceQueries } from "./queries";
import type { WorkspaceCache } from "./sync";

export default {
  preload: (queryClient) => queryClient.ensureQueryData(workspaceQueries.state),
  applyEvent(queryClient, event) {
    if (event.type !== "settings.changed") {
      workspaceQueries.state.apply(queryClient, event);
      return;
    }
    const previous = queryClient.getQueryData(workspaceQueries.state.queryKey)?.settings;
    workspaceQueries.state.apply(queryClient, event);
    if (!previous || !isSettingEqual("disabledProviders", previous, event.settings)) {
      void queryClient.invalidateQueries({ queryKey: providerQueries.all() });
      void sessionQueries.catalog.refresh(queryClient);
    }
  },
  refresh: workspaceQueries.state.refresh,
} satisfies WorkspaceCache;
