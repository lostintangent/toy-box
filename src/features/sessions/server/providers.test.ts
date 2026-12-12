import { expect, mock, onTestFinished, spyOn, test } from "bun:test";
import { homedir } from "node:os";
import { z } from "zod";
import { getStateDatabase } from "@/server/database";
import { openTestDatabase } from "@/server/testFixtures";
import { copilotProvider } from "@providers/server/copilot/provider";
import { codexProvider } from "@providers/server/codex/provider";
import { sessionProviders, getSessionProvider } from "@providers/server";
import * as cli from "@providers/server/cli";
import {
  createSession,
  getSessionDirectory,
  listSkills,
  listSessions,
  readSessionHistory,
  resolveSession,
  resumeSession,
} from "./providers";
import {
  setSessionProvider,
  deleteSessionRecord,
  readSession,
  insertSession,
} from "./state/sessions";
import type { SessionConnection } from "@providers/server/provider";
import { deleteSessionFiles, sessionArtifactsDirectory } from "./artifacts";
import { defineTool } from "./tools/definition";
import { updateSession } from "./state/registry";
import * as snapshots from "./state/snapshots";
import { subscribeWorkspaceEvents } from "@workspace/server/events";
import type { WorkspaceEvent } from "@workspace/model/events";

async function setup() {
  await openTestDatabase();
  spyOn(cli, "isInstalled").mockReturnValue(false);
  onTestFinished(() => mock.restore());
}

test.each(sessionProviders.map((provider) => provider.id))(
  "%s receives session-owned skills and interactive policy on creation and resume",
  async (providerId) => {
    await setup();
    const provider = getSessionProvider(providerId);
    const sessionId = `toy-box-test-${crypto.randomUUID()}`;
    onTestFinished(() => deleteSessionFiles(sessionId));
    const connection = { nativeId: "native" } as SessionConnection;
    const create = spyOn(provider, "create").mockResolvedValue(connection);
    const resume = spyOn(provider, "resume").mockResolvedValue(connection);
    const skills = spyOn(provider, "listSkills").mockResolvedValue([]);
    const result = await createSession(sessionId, {
      sessionType: "hyper",
      directory: "/tmp",
      name: "Named session",
      model: { provider: providerId, name: "model" },
      additionalInstructions: "Follow the host's instructions.",
    });
    expect(result).toEqual({ connection, provider: { id: providerId, sessionId: "native" } });
    const configuration = create.mock.calls[0]![1];
    expect(configuration.name).toBe("Named session");
    expect(configuration.allowUserQuestions).toBe(true);
    expect(configuration.instructions).toContain("Follow the host's instructions.");
    await listSkills("/tmp", providerId);
    expect(skills).toHaveBeenCalledWith("/tmp", configuration.skillDirectories);

    await resumeSession(sessionId, { sessionType: "worker", directory: "/tmp" });
    const resumed = resume.mock.calls[0]![1];
    expect(resumed.allowUserQuestions).toBe(false);
  },
);

test("public IDs keep their provider and discovered native sessions resolve back to them", async () => {
  await setup();
  const session = {
    id: "11111111-1111-4111-8111-111111111111",
    provider: { id: "codex", sessionId: "native-uuid" },
  };
  const draft = {
    id: session.id,
    artifactPath: "report.md",
    createdAt: new Date(42),
    updatedAt: new Date(42),
  };
  await insertSession(draft);
  const create = spyOn(codexProvider, "create").mockImplementation(async () => {
    expect(await readSession(session.id)).toEqual(draft);
    return { nativeId: session.provider.sessionId } as SessionConnection;
  });
  await createSession(session.id, {
    directory: "/tmp",
    sessionType: "standard",
    model: { name: "model", provider: "codex" },
    name: "Prepared session",
  });
  expect(create.mock.calls[0]![1].name).toBe("Prepared session");
  expect((await readSession(session.id))?.provider).toEqual(session.provider);
  expect(await resolveSession(session.id)).toEqual({
    provider: codexProvider,
    nativeId: "native-uuid",
  });
  await expect(
    setSessionProvider(session.id, { ...session.provider, sessionId: "different" }),
  ).rejects.toThrow("different provider history");
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "codex");
  spyOn(codexProvider, "listSessions").mockResolvedValue(
    ["native-uuid", "external"].map((nativeId) => ({
      nativeId,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    })),
  );
  expect((await listSessions()).map((session) => session.id)).toEqual([
    session.id,
    "codex:external",
  ]);
  expect(await resolveSession("codex:external")).toEqual({
    provider: codexProvider,
    nativeId: "external",
  });
});

test("listed sessions carry their worktree", async () => {
  await setup();
  const worktree = { path: "/worktrees/isolated", branch: "toy-box/isolated", baseBranch: "main" };
  await setSessionProvider("isolated", { id: "codex", sessionId: "native" });
  await (await getStateDatabase())`
    INSERT INTO worktrees (session_id, worktree_path, worktree_branch, worktree_base_branch)
    VALUES ('isolated', ${worktree.path}, ${worktree.branch}, ${worktree.baseBranch})`;
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "codex");
  const native = { nativeId: "native", createdAt: new Date(0), updatedAt: new Date(0) };
  spyOn(codexProvider, "listSessions").mockResolvedValue([native]);

  expect((await listSessions()).map((session) => session.worktree)).toEqual([worktree]);
});

test("providers receive tools bound to the public session that validate and answer with text", async () => {
  await setup();
  const sessionId = `toy-box-test-${crypto.randomUUID()}`;
  const create = spyOn(codexProvider, "create").mockResolvedValue({
    nativeId: "native",
  } as SessionConnection);
  await createSession(sessionId, {
    sessionType: "worker",
    directory: "/tmp",
    model: { provider: "codex", name: "model" },
    tools: [
      defineTool("echo", {
        parameters: z.object({ value: z.string().max(3, "Keep it to 3 characters.") }),
        handler: ({ value }, context) => ({ value, context }),
      }),
    ],
  });
  const [echo] = create.mock.calls[0]![1].tools;
  expect(await echo!.handler({ value: "ok" })).toBe(
    JSON.stringify({ value: "ok", context: { sessionId, directory: "/tmp" } }),
  );
  await expect(echo!.handler({ value: "long" })).rejects.toThrow(
    "✖ Keep it to 3 characters.\n  → at value",
  );
});

test("replayed history applies the same tool policy as live events", async () => {
  await setup();
  spyOn(codexProvider, "readHistory").mockResolvedValue([
    {
      type: "tool_start",
      toolName: "open_session",
      toolCallId: "call",
      arguments: { sessionId: "a" },
    },
    { type: "tool_end", toolCallId: "call", success: true },
  ]);
  expect(await readSessionHistory("codex:native")).toEqual([
    { type: "linked_session_added", sessionId: "a" },
  ]);
});

test("failed native preparation leaves the session a draft for retry", async () => {
  await setup();
  const session = { id: "retry", provider: { id: "codex", sessionId: "native" } };
  const draft = {
    id: session.id,
    artifactPath: "report.md",
    createdAt: new Date(42),
    updatedAt: new Date(42),
  };
  await insertSession(draft);
  spyOn(codexProvider, "create")
    .mockRejectedValueOnce(new Error("Creation failed"))
    .mockResolvedValue({ nativeId: session.provider.sessionId } as SessionConnection);
  const options = {
    directory: "/tmp",
    sessionType: "standard" as const,
    model: { name: "model", provider: "codex" },
    name: "Prepared session",
  };
  await expect(createSession(session.id, options)).rejects.toThrow("Creation failed");
  expect(await readSession(session.id)).toEqual(draft);

  await createSession(session.id, options);
  expect((await readSession(session.id))?.provider).toEqual(session.provider);
  expect(await resolveSession(session.id)).toEqual({ provider: codexProvider, nativeId: "native" });
});

test("grouping an imported session claims it once, keeping its identity and creation", async () => {
  await setup();
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "codex");
  const native = { nativeId: "external", createdAt: new Date(5), updatedAt: new Date(9) };
  spyOn(codexProvider, "listSessions").mockResolvedValue([native]);
  spyOn(codexProvider, "readSession").mockResolvedValue(native);
  const retain = spyOn(snapshots, "retainSessionSnapshots").mockResolvedValue();
  const events: WorkspaceEvent[] = [];
  onTestFinished(subscribeWorkspaceEvents((event) => events.push(event)));
  const id = "codex:external";

  await updateSession(id, { group: "pinned" });
  expect(await listSessions()).toEqual([
    {
      id,
      createdAt: native.createdAt,
      updatedAt: native.updatedAt,
      provider: { id: "codex", sessionId: "external" },
      group: "pinned",
    },
  ]);
  expect(retain).toHaveBeenLastCalledWith([id]);

  await updateSession(id, { group: null });
  expect((await listSessions())[0]).not.toHaveProperty("group");
  expect(retain).toHaveBeenLastCalledWith([]);
  expect(events).toEqual([
    { type: "session.upserted", session: { id, group: "pinned" } },
    { type: "session.upserted", session: { id, group: null } },
  ]);
});

test("imported identities are uniform and existing sessions cannot change providers", async () => {
  await setup();
  await expect(resolveSession("unknown")).rejects.toThrow("Session not found");
  expect(await resolveSession("copilot:external")).toEqual({
    provider: copilotProvider,
    nativeId: "external",
  });
  await expect(
    resumeSession("copilot:external", {
      directory: "/tmp",
      sessionType: "standard",
      model: { name: "model", provider: "codex" },
    }),
  ).rejects.toThrow("cannot change providers");
});

test("a session without a directory works in its artifacts folder, and its prompt names none", async () => {
  await setup();
  const sessionId = `toy-box-test-${crypto.randomUUID()}`;
  onTestFinished(() => deleteSessionFiles(sessionId));
  const connection = { nativeId: "native" } as SessionConnection;
  const create = spyOn(codexProvider, "create").mockResolvedValue(connection);

  await createSession(sessionId, {
    sessionType: "standard",
    model: { provider: "codex", name: "model" },
  });

  const [, configuration] = create.mock.calls[0]!;
  expect(configuration.directory).toBe(sessionArtifactsDirectory(sessionId));
  expect(configuration.instructions).not.toContain("current working directory");
});

test("a session resumes where its history ran, even at home, unless configuration names a directory", async () => {
  await setup();
  const sessionId = `toy-box-test-${crypto.randomUUID()}`;
  onTestFinished(() => deleteSessionFiles(sessionId));
  await setSessionProvider(sessionId, { id: "codex", sessionId: "native" });
  const resume = spyOn(codexProvider, "resume").mockResolvedValue({
    nativeId: "native",
  } as SessionConnection);
  spyOn(codexProvider, "readSession").mockResolvedValue({
    nativeId: "native",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    context: { directory: homedir() },
  });

  await resumeSession(sessionId, { sessionType: "standard" });
  await resumeSession(sessionId, { sessionType: "standard", directory: undefined });

  const [atHome, configured] = resume.mock.calls.map(([, configuration]) => configuration);
  expect(atHome!.directory).toBe(homedir());
  expect(atHome!.instructions).not.toContain("current working directory");
  expect(configured!.directory).toBe(sessionArtifactsDirectory(sessionId));
});

test("a native session has no workspace in its artifacts folder, or at home outside Git", async () => {
  await setup();
  spyOn(cli, "isInstalled").mockImplementation((id) => id === "codex");
  const home = {
    nativeId: "home",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    context: { directory: homedir() },
  };
  const repository = {
    ...home,
    nativeId: "repository",
    context: { ...home.context, gitRoot: "/" },
  };
  const artifacts = {
    ...home,
    nativeId: "artifacts",
    context: { directory: sessionArtifactsDirectory("codex:artifacts"), gitRoot: homedir() },
  };
  const sessions = [home, repository, artifacts];
  spyOn(codexProvider, "listSessions").mockResolvedValue(sessions);
  spyOn(codexProvider, "readSession").mockImplementation(async (nativeId) =>
    sessions.find((session) => session.nativeId === nativeId),
  );

  expect((await listSessions()).map(({ context }) => context?.directory)).toEqual([
    undefined,
    homedir(),
    undefined,
  ]);
  expect(await getSessionDirectory("codex:home")).toBeUndefined();
  expect(await getSessionDirectory("codex:repository")).toBe(homedir());
  expect(await getSessionDirectory("codex:artifacts")).toBeUndefined();
});

test.each([
  ["copilot", "creation"],
  ["copilot", "deletion"],
  ["codex", "creation"],
  ["codex", "deletion"],
] as const)("%s discovery preserves public ID during concurrent %s", async (providerId, change) => {
  await setup();
  const provider = providerId === "copilot" ? copilotProvider : codexProvider;
  spyOn(cli, "isInstalled").mockImplementation((id) => id === providerId);
  const session = {
    id: "managed-session",
    provider: { id: providerId, sessionId: "native-session" },
  };
  if (change === "deletion") await setSessionProvider(session.id, session.provider);
  spyOn(provider, "listSessions").mockImplementation(async () => {
    if (change === "creation") await setSessionProvider(session.id, session.provider);
    else await deleteSessionRecord(session.id);
    return [
      {
        nativeId: session.provider.sessionId,
        createdAt: new Date(0),
        updatedAt: new Date(0),
        title: "Managed session",
      },
    ];
  });

  expect((await listSessions()).map(({ id }) => id)).toEqual([session.id]);
});

test.each(["copilot", "codex"] as const)(
  "%s discovery waits for a discoverable native history to acquire its public ID",
  async (providerId) => {
    await setup();
    const provider = providerId === "copilot" ? copilotProvider : codexProvider;
    spyOn(cli, "isInstalled").mockImplementation((id) => id === providerId);
    const session = {
      id: "managed-session",
      provider: { id: providerId, sessionId: "native-session" },
    };
    const creating = Promise.withResolvers<void>();
    const created = Promise.withResolvers<Awaited<ReturnType<typeof provider.create>>>();
    const discovered = Promise.withResolvers<void>();
    spyOn(provider, "create").mockImplementation(() => {
      creating.resolve();
      return created.promise;
    });
    spyOn(provider, "listSessions").mockImplementation(async () => {
      discovered.resolve();
      return [
        {
          nativeId: session.provider.sessionId,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
      ];
    });
    const creation = createSession(session.id, {
      directory: "/tmp",
      sessionType: "worker",
      model: { provider: providerId, name: "model" },
    });
    await creating.promise;
    let published = false;
    const catalog = listSessions().then((sessions) => {
      published = true;
      return sessions;
    });
    try {
      await discovered.promise;
      await Bun.sleep(0);
      expect(published).toBe(false);
    } finally {
      created.resolve({ nativeId: session.provider.sessionId } as SessionConnection);
      await creation;
    }
    expect((await catalog).map(({ id }) => id)).toEqual([session.id]);
  },
);

test.each(["known session", "other provider"] as const)(
  "%s catalog entries do not wait for unrelated native creation",
  async (kind) => {
    await setup();
    spyOn(cli, "isInstalled").mockImplementation((id) => id === "copilot" || id === "codex");
    const session = { id: "creating", provider: { id: "codex", sessionId: "new-native" } };
    const created = Promise.withResolvers<Awaited<ReturnType<typeof codexProvider.create>>>();
    const creating = Promise.withResolvers<void>();
    spyOn(codexProvider, "create").mockImplementation(() => {
      creating.resolve();
      return created.promise;
    });
    const existing = {
      nativeId: "known-native",
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    if (kind === "known session")
      await setSessionProvider("known-public", { id: "codex", sessionId: existing.nativeId });
    spyOn(copilotProvider, "listSessions").mockResolvedValue(
      kind === "other provider" ? [existing] : [],
    );
    spyOn(codexProvider, "listSessions").mockResolvedValue(
      kind === "known session" ? [existing] : [],
    );
    const creation = createSession(session.id, {
      directory: "/tmp",
      sessionType: "worker",
      model: { provider: "codex", name: "model" },
    });
    await creating.promise;
    try {
      const catalog = await Promise.race([
        listSessions(),
        Bun.sleep(1000).then(() => {
          throw new Error("Catalog blocked on an unrelated creation");
        }),
      ]);
      expect(catalog.map(({ id }) => id)).toEqual([
        kind === "known session" ? "known-public" : "copilot:known-native",
      ]);
    } finally {
      created.resolve({ nativeId: session.provider.sessionId } as SessionConnection);
      await creation;
    }
  },
);
