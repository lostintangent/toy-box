// Claims scheduled work and dispatches it through the automation lifecycle.

import { broadcast } from "@workspace/server/events";
import { getStateDatabase } from "@/server/database";
import { AutomationDatabase } from "./database";
import { runAutomation } from "./index";

const POLL_INTERVAL_MS = 30_000;

export function startScheduler(): VoidFunction {
  const timer = setInterval(() => void runSchedulerTick(), POLL_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function runSchedulerTick(): Promise<void> {
  try {
    const claimed = await new AutomationDatabase(await getStateDatabase()).claimDue();
    // The claim durably advances nextRunAt, even when dispatch later fails.
    // Publish every claim before the first start, so an edit or delete made
    // during a start isn't overwritten by a stale claim.
    for (const automation of claimed) broadcast({ type: "automation.upserted", automation });
    for (const automation of claimed) {
      try {
        await runAutomation(automation.id);
      } catch (error) {
        console.error(`Failed to run scheduled automation ${automation.id}:`, error);
      }
    }
  } catch (error) {
    console.error("Failed to run automation scheduler tick:", error);
  }
}
