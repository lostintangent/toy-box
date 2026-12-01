import { expect, onTestFinished, spyOn, test } from "bun:test";
import type { Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as client from "./client";
import { ClaudeConnection } from "./connection";

/** A CLI that records what reaches it, and replays what the test says it took up. */
async function connectToFakeCli({ holdStopTask = false } = {}) {
  const wire: string[] = [];
  const written: SDKUserMessage[] = [];
  const stopTask = holdStopTask ? Promise.withResolvers<never>() : undefined;
  let reply!: ReadableStreamDefaultController<SDKMessage>;
  const output = new ReadableStream<SDKMessage>({
    start: (controller) => void (reply = controller),
  });
  const start = spyOn(client, "startClaudeQuery").mockImplementation(
    (_options, prompt?: AsyncIterable<SDKUserMessage>) => {
      // Like the SDK, write each input before reading the next.
      void (async () => {
        for await (const input of prompt ?? []) {
          await Bun.sleep(1);
          wire.push(input.type);
          written.push(input);
        }
      })();
      return {
        initializationResult: async () => ({}),
        interrupt: async () => void wire.push("interrupt"),
        stopTask: async (taskId: string) => {
          wire.push(`stopTask:${taskId}`);
          return stopTask?.promise;
        },
        [Symbol.asyncIterator]: () => output[Symbol.asyncIterator](),
        return: async () => ({ done: true, value: undefined }),
      } as unknown as Query;
    },
  );
  onTestFinished(() => start.mockRestore());
  const connection = await ClaudeConnection.open("native", {
    directory: "/tmp",
    allowUserQuestions: false,
    tools: [],
    instructions: "",
    skillDirectories: [],
  });
  onTestFinished(() => connection.disconnect());
  return {
    connection,
    wire,
    failStopTask(error: Error) {
      stopTask?.reject(error);
    },
    async takeUp(index: number) {
      while (!written[index]) await Bun.sleep(0);
      reply.enqueue({ ...written[index], isReplay: true } as SDKMessage);
    },
    async reportTasks(tasks: { task_id: string; task_type: string; description: string }[]) {
      reply.enqueue({
        type: "system",
        subtype: "background_tasks_changed",
        tasks,
        uuid: crypto.randomUUID(),
        session_id: "native",
      } as SDKMessage);
      await Bun.sleep(1);
    },
  };
}

test("Stop right after a send that starts a turn interrupts once the CLI takes it up, so the prompt stays in history", async () => {
  const cli = await connectToFakeCli();

  await cli.connection.send({ role: "user", clientId: "first", content: "Start" });
  const stopped = cli.connection.abort();
  await Bun.sleep(10);
  expect(cli.wire).toEqual(["user"]);

  await cli.takeUp(0);
  await stopped;
  expect(cli.wire).toEqual(["user", "interrupt"]);
});

test("Stop right after a steer interrupts once the SDK has written it, so the CLI cancels it", async () => {
  const cli = await connectToFakeCli();
  await cli.connection.send({ role: "user", clientId: "first", content: "Start" });
  await cli.takeUp(0);

  await cli.connection.send({ role: "user", clientId: "steer", content: "Also", immediate: true });
  await cli.connection.abort();

  expect(cli.wire).toEqual(["user", "user", "interrupt"]);
});

test("Stop interrupts then stops each live local_bash task", async () => {
  const cli = await connectToFakeCli();
  await cli.reportTasks([{ task_id: "old", task_type: "local_bash", description: "old" }]);
  await cli.reportTasks([
    { task_id: "bash-1", task_type: "local_bash", description: "sleep" },
    { task_id: "agent-1", task_type: "local_agent", description: "agent" },
    { task_id: "bash-2", task_type: "local_bash", description: "sleep 2" },
  ]);
  await cli.connection.abort();
  expect(cli.wire).toEqual(["interrupt", "stopTask:bash-1", "stopTask:bash-2"]);
});

test("Stop does not wait for stopTask and logs a later failure", async () => {
  const cli = await connectToFakeCli({ holdStopTask: true });
  const warning = Promise.withResolvers<unknown[]>();
  const warn = spyOn(console, "warn").mockImplementation((...args) => warning.resolve(args));
  try {
    await cli.reportTasks([{ task_id: "bash-1", task_type: "local_bash", description: "sleep" }]);
    await cli.connection.abort();
    expect(cli.wire).toEqual(["interrupt", "stopTask:bash-1"]);
    cli.failStopTask(new Error("Refused"));
    expect(await warning.promise).toEqual([
      expect.stringContaining("bash-1"),
      expect.objectContaining({ message: "Refused" }),
    ]);
  } finally {
    warn.mockRestore();
  }
});
