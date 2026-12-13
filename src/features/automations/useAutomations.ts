import { useSuspenseQuery } from "@tanstack/react-query";
import { useWorkspaceSelector } from "@workspace/hooks/state";
import { automationQueries } from "./queries";

/** The automations this workspace shows: those whose provider isn't disabled. */
export function useAutomations() {
  const disabledProviders = useWorkspaceSelector(
    (workspace) => workspace.settings.disabledProviders,
  );
  return useSuspenseQuery({
    ...automationQueries.list,
    select: (list) =>
      list.filter((automation) => !disabledProviders.includes(automation.model.provider)),
  }).data;
}
