import { mutationOptions } from "@tanstack/react-query";
import {
  createAutomation,
  deleteAutomation,
  runAutomation,
  updateAutomation,
} from "./server/functions";
import { optimisticMutation } from "@workspace/sync";
import type { AutomationOptions } from "./model";

export const automationMutations = {
  /** Updates the automation with this ID, or creates one without it. */
  save: (automationId?: string) =>
    mutationOptions({
      mutationFn: (input: AutomationOptions) =>
        automationId
          ? updateAutomation({ data: { automationId, ...input } })
          : createAutomation({ data: input }),
    }),

  delete: (automationId: string) =>
    optimisticMutation({ type: "automation.deleted", automationId }, () =>
      deleteAutomation({ data: { automationId } }),
    ),

  run: () =>
    mutationOptions({
      mutationFn: (automationId: string) => runAutomation({ data: { automationId } }),
    }),
};
