import type { Thread } from "./protocol";
import { readPages, type CodexTransport } from "./protocol/transport";

/** Read stored turns without attaching to the thread's execution. */
export async function readThreadHistory(rpc: CodexTransport, threadId: string): Promise<Thread> {
  const { thread } = await rpc.request("thread/read", { threadId });
  const turns = await Array.fromAsync(
    readPages((cursor) =>
      rpc.request("thread/turns/list", {
        threadId,
        cursor,
        limit: 100,
        sortDirection: "asc",
        itemsView: "full",
      }),
    ),
  );
  return { ...thread, turns };
}
