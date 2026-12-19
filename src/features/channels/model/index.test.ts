import { describe, expect, test } from "bun:test";
import { machineFile, sessionFile, workspaceFileId, type WorkspaceFile } from "@files/model";
import type { ChannelAgent, ChannelArtifact, ChannelMember } from "./index";
import {
  agentHandleFromName,
  channelAttention,
  channelArtifactsNewestFirst,
  channelAudienceLabel,
  channelLead,
  channelRoutineInputSchema,
  channelSystemMessageContentSchema,
  channelUnreadAfter,
  createChannelInputSchema,
  linkedArtifact,
  editChannelInputSchema,
  isForUser,
  markChannelReadInputSchema,
  markChannelThreadReadInputSchema,
  postChannelMessageInputSchema,
  CHANNEL_ATTACHMENTS,
  resolveChannelAudience,
  selfUpdateChannelMemberInputSchema,
  setChannelAgentStatusInputSchema,
  splitAgentMentionText,
  updateChannelInputSchema,
} from "./index";

const model = { provider: "copilot", name: "gpt-5.5" };
const members: ChannelMember[] = [
  { channelId: "channel", id: "critic", name: "Critic", model },
  { channelId: "channel", id: "builder", name: "Builder", model },
];
const lead = channelLead("lead");

const user = { type: "user" } as const;
const critic = { type: "agent", agentId: "critic" } as const;
const leadSender = { type: "agent", agentId: lead.id } as const;

function audience(content: string, sender: typeof user | typeof critic | typeof leadSender = user) {
  return resolveChannelAudience({ content, sender, lead, members });
}

describe("channel delivery policy", () => {
  test("unmentioned messages route to the intrinsic lead", () => {
    expect(audience("Please review")).toEqual([lead]);
    expect(audience("Here is my review", critic)).toEqual([lead]);
    expect(audience("Here is the plan", leadSender)).toEqual([]);
  });

  test("mentions route to exact agents without waking the sender", () => {
    expect(audience("@critic Please review")).toEqual([members[0]]);
    expect(audience("@lead Please review")).toEqual([lead]);
    expect(audience("@everyone Please review")).toEqual([lead, ...members]);
    expect(audience("@critci Please review")).toEqual([]);
    expect(audience("@critic @builder please check", critic)).toEqual([members[1]]);
    expect(audience("@everyone please check", critic)).toEqual([lead, members[1]]);
    expect(audience("@builder @builder", critic)).toEqual([members[1]]);
  });
  test.each<{ acknowledgedRequest: boolean; expected: ChannelAgent[] }>([
    { acknowledgedRequest: true, expected: [lead, members[1]!] },
    { acknowledgedRequest: false, expected: [members[1]!] },
  ])(
    "request acknowledgement wakes the lead alongside mentions ($acknowledgedRequest)",
    ({ acknowledgedRequest, expected }) => {
      expect(
        resolveChannelAudience({
          content: "@builder use blue",
          sender: user,
          lead,
          members,
          acknowledgedRequest,
        }),
      ).toEqual(expected);
    },
  );
});

test("a message is for the user when it names @user, or comes from the lead without opening on a mention", () => {
  const forUser = (content: string, sender = leadSender, request?: true) =>
    isForUser({ id: content, sequence: 1, timestamp: "", sender, content, request }, lead);
  expect(forUser("The release shipped.")).toBe(true);
  expect(forUser("The guide is ready, thanks to @builder.")).toBe(true);
  expect(forUser("@user The build is ready.")).toBe(true);
  expect(forUser("@critic Please review, and @user here's where it stands.")).toBe(true);
  expect(forUser("@user The tests pass now.", critic)).toBe(true);
  expect(forUser("@lead The tests pass now.", critic)).toBe(false);
  expect(forUser("@critic Please review.")).toBe(false);
  expect(forUser("@everyone Standup.")).toBe(false);
  expect(forUser("@critic Which color?", leadSender, true)).toBe(true);
  expect(forUser("The review is done.", critic)).toBe(false);
});

describe("channel unread position", () => {
  test("unread messages follow the read position while anything does", () => {
    expect(channelUnreadAfter({ seenThrough: 4, latestSequence: 7 })).toBe(4);
    expect(channelUnreadAfter({ seenThrough: 0, latestSequence: 2 })).toBe(0);
  });

  test("a fully read channel has no unread position", () => {
    expect(channelUnreadAfter({ seenThrough: 7, latestSequence: 7 })).toBeNull();
  });
});

describe("channel attention", () => {
  // Message 2 is unread, and it's for you only when the inbox holds it. The request cursor has already
  // cleared, as when an entry arrives before its inbox, so only the inbox can say a request is open.
  const channel = {
    latestSequence: 2,
    seenThrough: 1,
    requestSequence: null,
    completedSequence: null,
    inbox: [],
  };
  const update = {
    id: "update",
    sequence: 2,
    timestamp: new Date(0).toISOString(),
    sender: { type: "agent" as const, agentId: "channel" },
    content: "The build is green.",
  };
  const question = { ...update, id: "question", content: "Ship it?", request: true as const };

  test.each([
    { request: true, done: true, forYou: false, open: false, expected: "waiting" },
    { request: true, done: true, forYou: false, open: true, expected: "waiting" },
    { request: false, done: true, forYou: false, open: false, expected: "finished" },
    { request: false, done: true, forYou: false, open: true, expected: undefined },
    { request: false, done: false, forYou: true, open: false, expected: "unread" },
    { request: false, done: false, forYou: true, open: true, expected: undefined },
    { request: false, done: false, forYou: false, open: false, expected: undefined },
  ])(
    "request=$request done=$done forYou=$forYou open=$open asks for $expected",
    ({ request, done, forYou, open, expected }) => {
      const current = {
        ...channel,
        completedSequence: done ? 2 : null,
        inbox: [...(request ? [question] : []), ...(forYou ? [update] : [])],
      };
      expect(channelAttention(current, open)).toBe(expected);
    },
  );
});

test("artifacts sort newest first without mutating input or reordering equal timestamps", () => {
  const artifacts: readonly ChannelArtifact[] = Object.freeze(
    [
      "2026-10-23T16:00:00+02:00",
      "2026-10-23T15:00:00Z",
      "2026-10-23T15:00:00.000Z",
      "2026-10-23T13:00:00Z",
    ].map((sharedAt, index) => ({
      id: `artifact-${index}`,
      file: { kind: "machine" as const, path: `/artifact-${index}.md` },
      title: `Artifact ${index}`,
      sharedAt,
    })),
  );
  expect(channelArtifactsNewestFirst(artifacts)).toEqual([
    artifacts[1]!,
    artifacts[2]!,
    artifacts[0]!,
    artifacts[3]!,
  ]);
});

describe("file links name shared artifacts", () => {
  const artifact = (file: WorkspaceFile, sharedAt: string): ChannelArtifact => ({
    id: workspaceFileId(file),
    file,
    title: file.path,
    sharedAt,
  });
  const plan = artifact(machineFile("/Users/me/My Project/docs/plan.md"), "2026-11-18T09:00:00Z");
  const leadNotes = artifact(sessionFile("channel-1", "notes.md"), "2026-11-18T10:00:00Z");
  const builderNotes = artifact(sessionFile("builder", "notes.md"), "2026-11-18T11:00:00Z");
  const design = artifact(sessionFile("builder", "designs/ui.svg"), "2026-11-18T12:00:00Z");
  const artifacts = [plan, leadNotes, builderNotes, design];
  const directory = "/Users/me/My Project";

  test.each([
    ["a relative path against the directory", "file:./docs/../docs/plan.md", directory, plan],
    [
      "a session's artifacts folder under any home",
      "file:/home/someone/.toy-box/sessions/builder/artifacts/designs/ui.svg",
      directory,
      design,
    ],
    [
      "an absolute path without a directory",
      "file:/Users/me/My%20Project/docs/plan.md",
      undefined,
      plan,
    ],
    ["a relative path without a directory as the newest", "file:notes.md", undefined, builderNotes],
    [
      "a relative session path in a channel with a directory",
      "file:notes.md",
      directory,
      undefined,
    ],
    ["a malformed escape", "file:docs/%E0%A4%A.md", directory, undefined],
  ])("resolves %s", (_, href, directory, expected) => {
    expect(linkedArtifact(href, { artifacts, directory })).toBe(expected);
  });
});

describe("channel audience labels", () => {
  test("names each agent a message reaches", () => {
    expect(channelAudienceLabel([members[0]!, members[1]!], 3)).toBe("Critic, Builder");
  });

  test("reaching every agent the sender could reads as Everyone", () => {
    expect(channelAudienceLabel([lead, members[0]!, members[1]!], 3)).toBe("Everyone");
    expect(channelAudienceLabel([members[0]!, members[1]!], 2)).toBe("Everyone");
  });

  test("a lone recipient is named, even when it's the only one reachable", () => {
    expect(channelAudienceLabel([lead], 1)).toBe("Lead");
  });
});

describe("channel agent mentions", () => {
  test("derives safe handles", () => {
    expect(agentHandleFromName("Design Critic")).toBe("design-critic");
  });

  test("splits visible mentions without treating email addresses as mentions", () => {
    expect(splitAgentMentionText("Ask @Critic, then dev@example.com.")).toEqual([
      { type: "text", content: "Ask " },
      { type: "mention", content: "@Critic", handle: "critic" },
      { type: "text", content: ", then dev@example.com." },
    ]);
  });

  test("accepts SVG path data for avatars but rejects markup", () => {
    expect(
      selfUpdateChannelMemberInputSchema.safeParse({
        avatar: { mark: "M5 12h14M12 5v14", color: "#7c3aed" },
      }).success,
    ).toBe(true);
    expect(
      selfUpdateChannelMemberInputSchema.safeParse({
        avatar: { mark: "<path />", color: "#7c3aed" },
      }).success,
    ).toBe(false);
  });
});

test("a working status points to at most one assigned message", () => {
  expect(
    setChannelAgentStatusInputSchema.safeParse({
      status: "Reviewing and implementing",
      lookingAt: 1,
      workingOn: 1,
    }).success,
  ).toBe(false);
});

test("channel previews accept validated URL or screen targets", () => {
  expect(
    updateChannelInputSchema.safeParse({ preview: { kind: "url", url: "http://127.0.0.1:3000" } })
      .success,
  ).toBe(true);
  expect(
    updateChannelInputSchema.safeParse({ preview: { kind: "url", url: "/?files=%5B%5D" } }).success,
  ).toBe(true);
  expect(
    updateChannelInputSchema.safeParse({ preview: { kind: "url", url: "javascript:alert(1)" } })
      .success,
  ).toBe(false);
  expect(
    updateChannelInputSchema.safeParse({ preview: { kind: "url", url: "//example.com" } }).success,
  ).toBe(false);
  for (const url of ["/preview", "https://example.com", null]) {
    expect(
      channelSystemMessageContentSchema.safeParse({
        type: "preview_changed",
        actor: user,
        preview: url ? { kind: "url", url } : null,
      }).success,
    ).toBe(true);
  }
  expect(
    channelSystemMessageContentSchema.safeParse({
      type: "preview_changed",
      actor: user,
      preview: { kind: "url", url: "javascript:alert(1)" },
    }).success,
  ).toBe(false);
  expect(
    updateChannelInputSchema.safeParse({ preview: { kind: "screen", screenId: "screen" } }).success,
  ).toBe(true);
  expect(
    updateChannelInputSchema.safeParse({ preview: { kind: "screen", screenId: "" } }).success,
  ).toBe(false);
  expect(
    updateChannelInputSchema.safeParse({
      preview: { kind: "screen", screenId: "screen", url: "/preview" },
    }).success,
  ).toBe(false);
});

test("lead edits allow clearing optional fields and require a change", () => {
  expect(updateChannelInputSchema.safeParse({ purpose: null, directory: null }).success).toBe(true);
  expect(updateChannelInputSchema.safeParse({}).success).toBe(false);
});

test("working directories must be absolute on create and update", () => {
  const model = { provider: "copilot", name: "gpt-5.5" };
  const createWith = (directory: string) =>
    createChannelInputSchema.safeParse({ name: "Build", directory, model }).success;
  const updateWith = (directory: string) =>
    updateChannelInputSchema.safeParse({ directory }).success;

  expect(createWith("project")).toBe(false);
  expect(updateWith("project")).toBe(false);
  expect(createWith("/Users/me/project")).toBe(true);
});

test("user messages require content or attachments and validate thread routing", () => {
  const message = { id: "message", channelId: "channel", content: "Hello" };
  const upload = (mimeType: string, bytes = 3) => ({
    mimeType,
    base64: Buffer.alloc(bytes).toString("base64"),
  });
  expect(postChannelMessageInputSchema.safeParse(message).success).toBe(true);
  expect(
    postChannelMessageInputSchema.safeParse({ ...message, threadRootSequence: 4 }).success,
  ).toBe(true);
  expect(
    postChannelMessageInputSchema.safeParse({
      ...message,
      threadRootSequence: 4,
      alsoPostToChannel: true,
    }).success,
  ).toBe(true);
  expect(
    postChannelMessageInputSchema.safeParse({ ...message, alsoPostToChannel: true }).success,
  ).toBe(false);
  expect(
    postChannelMessageInputSchema.safeParse({ ...message, threadRootSequence: 1.5 }).success,
  ).toBe(false);
  expect(
    postChannelMessageInputSchema.safeParse({
      ...message,
      content: "",
      attachments: [
        upload("image/png"),
        upload("video/quicktime", CHANNEL_ATTACHMENTS.maxBytes),
        upload("video/mp4"),
      ],
    }).success,
  ).toBe(true);
  for (const change of [
    { content: "" },
    { content: "A".repeat(12_001) },
    { sender: { type: "agent", agentId: "lead" } },
    { attachments: [upload("application/pdf")] },
    // Base64 encodes whole groups of three bytes, so the cap holds to within two.
    { attachments: [upload("video/mp4", CHANNEL_ATTACHMENTS.maxBytes + 3)] },
  ]) {
    expect(postChannelMessageInputSchema.safeParse({ ...message, ...change }).success).toBe(false);
  }
});

test("read positions are nonnegative integer sequences", () => {
  for (const sequence of [0, 1]) {
    expect(markChannelReadInputSchema.safeParse({ channelId: "channel", sequence }).success).toBe(
      true,
    );
  }
  for (const sequence of [-1, 1.5]) {
    expect(markChannelReadInputSchema.safeParse({ channelId: "channel", sequence }).success).toBe(
      false,
    );
  }
});

test("thread read positions require a positive root and nonnegative sequence", () => {
  expect(
    markChannelThreadReadInputSchema.safeParse({
      channelId: "channel",
      rootSequence: 1,
      sequence: 0,
    }).success,
  ).toBe(true);
  for (const [rootSequence, sequence] of [
    [0, 1],
    [1, -1],
    [1, 1.5],
  ]) {
    expect(
      markChannelThreadReadInputSchema.safeParse({
        channelId: "channel",
        rootSequence,
        sequence,
      }).success,
    ).toBe(false);
  }
});

test("property events carry exactly the value their field allows", () => {
  const actor = { type: "user" };
  expect(
    channelSystemMessageContentSchema.safeParse({
      type: "channel_purpose_changed",
      actor,
      purpose: null,
    }).success,
  ).toBe(true);
  expect(
    channelSystemMessageContentSchema.safeParse({ type: "channel_renamed", actor, name: null })
      .success,
  ).toBe(false);
  expect(
    channelSystemMessageContentSchema.safeParse({
      type: "channel_renamed",
      actor,
      name: "Plan",
      purpose: "Extra",
    }).success,
  ).toBe(false);
});

test("channel edits change only allowed properties", () => {
  expect(
    editChannelInputSchema.safeParse({
      channelId: "channel",
      name: "Planning",
      purpose: null,
      model: { provider: "copilot", name: "gpt-5.5" },
    }).success,
  ).toBe(true);
  expect(editChannelInputSchema.safeParse({ channelId: "channel" }).success).toBe(false);
  expect(
    editChannelInputSchema.safeParse({
      channelId: "channel",
      directory: "/different-project",
    }).success,
  ).toBe(false);
});

describe("channel routines", () => {
  test.each(["0 9 * * 1-5", "30 */2 * * *", "0 * * * *", "15 8 1 * *"])(
    "accepts %s because one fixed minute runs at most hourly",
    (schedule) => {
      expect(
        channelRoutineInputSchema.safeParse({ title: "CI", schedule, prompt: "Check CI" }).success,
      ).toBe(true);
    },
  );

  test.each(["*/15 * * * *", "0,30 9 * * *", "0-5 9 * * *", "@hourly", "0 0 9 * * *"])(
    "rejects %s",
    (schedule) => {
      expect(
        channelRoutineInputSchema.safeParse({ title: "CI", schedule, prompt: "Check CI" }).success,
      ).toBe(false);
    },
  );
});
