import type { JSONType } from "zod";
import type { WorkspaceFile } from "@files/model";
import type { Preview } from "@/shared/preview";
import type { EntityGroup } from "@/shared/entityGroup";
import type { ModelConfiguration } from "@providers/model";
import type { Attachment } from "@/shared/attachments/model";
import type { SessionSystemMessage } from "./systemMessages";
import type { SessionType } from "./protocol";
import type { FileDiffStats } from "./fileDiffs";

export type SessionContext = {
  directory?: string;
  gitRoot?: string;
  repository?: string;
  branch?: string;
};

/** Identity and catalog metadata. A session without a provider has not started. */
export type Session = {
  id: string;
  provider?: {
    id: string;
    /** Native ID override; omitted when the provider uses this session's ID. */
    sessionId?: string;
  };
  context?: SessionContext;
  title?: string;
  createdAt: Date;
  updatedAt: Date;
  /** Initial artifact, supplied as the first turn's subject. */
  artifactPath?: string;
  worktree?: SessionWorktree;
  /** Absent or null when each client groups the session itself. Pinned sessions stay warm to open. */
  group?: EntityGroup;
};

export type { SessionSystemMessage } from "./systemMessages";
export type { SessionLaunch, SessionLocation, SessionType } from "./protocol";

export type SessionSkill = {
  name: string;
  description: string;
  type: "project" | "global";
  path?: string;
};

export type SessionWorktree = {
  path: string;
  branch: string;
  baseBranch: string;
};

export type SessionOwnership =
  | { type: "automation" }
  | { type: "worker"; parentSessionId: string | null };

export type SessionCatalog = {
  sessions: Session[];
  /** Durable ownership can precede, and outlive recreation of, a backing session. */
  ownership: Record<string, SessionOwnership>;
};

export type TodoStatus = "pending" | "in_progress" | "done" | "blocked";

export type TodoItem = {
  id: string;
  title: string;
  status: TodoStatus;
};

export type TodoItemPatch =
  | { type: "replace_all"; items: TodoItem[] }
  | { type: "upsert"; id: string; title?: string; status?: TodoStatus }
  | { type: "update_all"; status: TodoStatus }
  | { type: "delete"; id: string };

export type SessionStatus =
  | "idle"
  | "thinking"
  | "retrying"
  | "compacting"
  | "reasoning"
  | "responding"
  | "background";

/** The observable result of waiting for a session's current execution. */
export type SessionCompletion = {
  status: "completed" | "failed" | "timed_out";
  response?: string;
  error?: string;
};

export type SessionCanvas = {
  key: string;
  extensionId?: string;
  extensionName?: string;
  canvasId: string;
  instanceId: string;
  title: string;
  url: string;
  status?: string;
  input?: JSONType;
  revision: number;
};

type SessionCanvasOpen = Omit<SessionCanvas, "key" | "revision">;

/** A file in the session's artifacts directory; its path is relative to that directory. */
export type SessionArtifact = {
  path: string;
  /** Last modification time in epoch milliseconds. */
  updatedAt: number;
};

/** How much of the model's context window the conversation occupies, as the provider reports it. */
export type ContextUsage = {
  tokens: number;
  tokenWindow: number;
};

/** Canonical reduced state for a session at any point in time. */
export type SessionState = {
  messages: Message[];
  /** How many messages precede `messages[0]` when a client holds only later pages. */
  messageOffset?: number;
  /** Line counts of the session's successful top-level edits and patches, keyed
   *  without a cwd so each reader resolves them against its own. */
  diff?: FileDiffStats;
  /** Input waiting behind the turn. A message enters once and only its status moves after that:
   *  `queued` while cancellable, `submitting` while its provider call is in flight, and
   *  `submitted` until the provider echoes it. */
  queuedMessages: Array<SessionMessage & { status: "queued" | "submitting" | "submitted" }>;
  model?: ModelConfiguration;
  /** Reported while the provider runs; native histories do not retain it. */
  contextUsage?: ContextUsage;
  todos: TodoItem[];
  linkedSessionIds: string[];
  canvases: SessionCanvas[];
  preview?: Preview;
  artifacts: SessionArtifact[];
  openedFiles: WorkspaceFile[];
  /** The point in history this state reflects: its last reduced event's revision, or the
   *  one stamped when it was rebuilt, and 0 before any. */
  revision: number;
  status: SessionStatus;
  reasoningContent: string;
};

export type UserMessage = {
  /** Identifies the client submission across queued, optimistic, and canonical forms. */
  clientId?: string;
  rewindable?: boolean;
  role: "user";
  content: string;
  attachments?: Attachment[];
  timestamp?: string;
};

export type SystemMessage = {
  /** Identifies the submission when the provider preserves it in history. */
  clientId?: string;
  role: "system";
  content: SessionSystemMessage;
  timestamp?: string;
};

export type AssistantMessage = {
  role: "assistant";
  /** Native identity shared by streamed and committed content. */
  messageId?: string;
  content: string;
  error?: string;
  toolCalls?: ToolCall[];
  timestamp?: string;
};

export type Message = UserMessage | SystemMessage | AssistantMessage;

/** An identified user or system message submitted to a Session. */
export type SessionMessage =
  | (Omit<UserMessage, "clientId" | "rewindable" | "timestamp"> & {
      clientId: string;
      model?: ModelConfiguration;
      immediate?: true;
    })
  | (Omit<SystemMessage, "clientId" | "timestamp"> & {
      clientId: string;
      /** What the agent receives in place of the displayed content. */
      prompt: string;
      /** A deferred message collapses into a queued one with the same key. */
      coalesceKey?: string;
      immediate?: true;
    });

/** A child agent's provider-native transcript, nested under the agent tool call that spawned it. */
export type SubagentTranscript = {
  content?: string;
  model?: ModelConfiguration;
  reasoningContent?: string;
  toolCalls?: ToolCall[];
};

export type SessionQuestionBase = {
  question: string;
  choices?: string[];
  allowFreeform: boolean;
  /** Omitted means blocking, preserving the original single-question contract. */
  blocking?: boolean;
  secret?: boolean;
};

export type SessionQuestion = SessionQuestionBase &
  (
    | { state: "unanswered" }
    | { state: "pending"; requestId: string }
    | { state: "answered"; answer: string }
  );

export type ToolCall = {
  id: string;
  name: string;
  arguments: { [key: string]: JSONType };
  /** The running tool's most recent output; its result replaces it. */
  output?: string;
  result?: {
    content: string;
    success: boolean;
    details?: string;
    /** Images the tool produced, such as native image generation. */
    attachments?: Attachment[];
  };
  subagent?: SubagentTranscript;
  question?: SessionQuestion;
};

export type SessionEvent = (
  | {
      type: "user_message";
      rewindable?: boolean;
      content: string;
      attachments?: Attachment[];
      timestamp?: string;
      clientId?: string;
    }
  | {
      type: "system_message";
      content: SessionSystemMessage;
      timestamp?: string;
      clientId?: string;
    }
  | {
      type: "assistant_message";
      content: string;
      messageId?: string;
      parentToolCallId?: string;
    }
  // Deltas append verbatim; complete messages and reasoning replace their previews.
  | { type: "delta"; content: string; messageId?: string }
  | { type: "reasoning_delta"; content: string; parentToolCallId?: string }
  | { type: "reasoning"; content: string; parentToolCallId?: string }
  | {
      type: "tool_start";
      toolName: string;
      toolCallId: string;
      parentToolCallId?: string;
      arguments: { [key: string]: JSONType };
      question?: SessionQuestionBase;
    }
  | {
      type: "tool_end";
      toolCallId: string;
      parentToolCallId?: string;
      success: boolean;
      result?: string;
      details?: string;
      attachments?: Attachment[];
    }
  // Live output appended to a running tool call.
  | { type: "tool_output_delta"; toolCallId: string; parentToolCallId?: string; content: string }
  | { type: "context_usage_changed"; usage: ContextUsage }
  | {
      type: "question_requested";
      toolCallId: string;
      requestId: string;
      question: SessionQuestionBase;
    }
  | {
      type: "question_resolved";
      toolCallId: string;
      answer: string;
    }
  | { type: "question_cancelled"; toolCallId: string }
  | { type: "status"; status: SessionStatus }
  | { type: "todos_patch"; patches: TodoItemPatch[] }
  | { type: "session_title_changed"; title: string }
  | { type: "message_queued"; message: SessionMessage }
  | {
      type: "message_status_changed";
      clientId: string;
      status: "submitting" | "submitted";
    }
  | { type: "message_cancelled"; clientId: string }
  | { type: "model_changed"; model: ModelConfiguration; parentToolCallId?: string }
  | { type: "linked_session_added"; sessionId: string }
  | { type: "linked_session_removed"; sessionId: string }
  | { type: "canvas_opened"; canvas: SessionCanvasOpen }
  | { type: "preview_changed"; preview: Preview | null }
  | { type: "artifacts_changed"; artifacts: SessionArtifact[] }
  | { type: "file_opened"; file: WorkspaceFile }
  | { type: "file_closed"; file: WorkspaceFile }
  | { type: "end"; reason: "idle" | "error"; error?: string }
) & {
  revision?: number;
};

/** A subscription brings its subscriber current, with a replay after its cursor and then
 *  `resumed` or with a `snapshot`, then sends live events until `end`. */
export type SessionSubscriptionEvent =
  | { type: "snapshot"; state: SessionState }
  | { type: "resumed" }
  | SessionEvent
  | { type: "deleted"; sessionId: string };

export type SessionUpdate = Pick<Session, "id"> &
  Partial<Omit<Session, "id" | "createdAt" | "updatedAt">> & {
    createdAt?: string;
    updatedAt?: string;
    parentSessionId?: string;
    sessionType?: SessionType;
  };

declare module "@workspace/model/events" {
  interface WorkspaceEvents {
    sessions:
      | { type: "session.upserted"; session: SessionUpdate }
      | { type: "session.deleted"; sessionId: string }
      | { type: "session.touched"; sessionId: string }
      | {
          type: "session.running" | "session.waiting" | "session.background";
          sessionId: string;
          at: number;
        }
      | { type: "session.idle" | "session.read"; sessionId: string }
      /** A finished run, with the error it ended in when it failed. */
      | { type: "session.unread"; sessionId: string; error?: string };
  }
}
