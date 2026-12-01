import type { ComponentType } from "react";
import { Database, FileText, Globe, Search, SquareTerminal } from "lucide-react";
import { toRelativePath } from "@files/model/paths";
import type { ToolCall } from "../../../../model";
import { useCurrentSession } from "../../../CurrentSessionContext";
import { AgentToolCall } from "./AgentToolCall";
import { FileDiffToolCall } from "./FileDiffToolCall";
import { QuestionToolCall } from "./QuestionToolCall";
import { SkillToolCall } from "./SkillToolCall";
import { TextBlock } from "./TextBlock";
import { ToolCallCard } from "./ToolCallCard";

export type ToolCallProps = {
  toolCall: ToolCall;
  isActive: boolean;
};

const TOOL_RENDERERS: Record<string, ComponentType<ToolCallProps>> = {
  bash: BashToolCall,
  read: ReadToolCall,
  glob: GlobToolCall,
  grep: GlobToolCall,
  web_search: GlobToolCall,
  edit: FileDiffToolCall,
  patch: FileDiffToolCall,
  fetch: WebFetchToolCall,
  sql: SqlToolCall,
  agent: AgentToolCall,
  skill: SkillToolCall,
};

export function ToolCallMessage({ toolCall, isActive }: ToolCallProps) {
  if (toolCall.question) {
    return <QuestionToolCall question={toolCall.question} />;
  }

  const Renderer = TOOL_RENDERERS[toolCall.name] ?? DefaultToolCall;
  return <Renderer toolCall={toolCall} isActive={isActive} />;
}

function BashToolCall({ toolCall, ...props }: ToolCallProps) {
  const description = (toolCall.arguments.description as string) || "Running command...";
  const command = toolCall.arguments.command as string | undefined;

  return (
    <ToolCallCard {...props} toolCall={toolCall} icon={SquareTerminal} label={description}>
      <TextBlock title="Command" maxHeight="max-h-32">
        {command}
      </TextBlock>
      <TextBlock title="Results">{toolCall.result?.content}</TextBlock>
    </ToolCallCard>
  );
}

function ReadToolCall({ toolCall, ...props }: ToolCallProps) {
  const { cwd } = useCurrentSession();
  const path =
    (toolCall.arguments.path as string) ||
    (toolCall.arguments.filePath as string) ||
    "Unknown file";

  return (
    <ToolCallCard {...props} toolCall={toolCall} icon={FileText} label={toRelativePath(path, cwd)}>
      <TextBlock maxHeight="max-h-64">{toolCall.result?.content}</TextBlock>
    </ToolCallCard>
  );
}

function GlobToolCall({ toolCall, ...props }: ToolCallProps) {
  const { cwd } = useCurrentSession();
  const pattern =
    (toolCall.arguments.glob as string) ||
    (toolCall.arguments.pattern as string) ||
    (toolCall.arguments.query as string) ||
    "Unknown pattern";
  const searchPath = toolCall.arguments.path as string;

  return (
    <ToolCallCard {...props} toolCall={toolCall} icon={Search} label={pattern}>
      <TextBlock title="Path">{searchPath ? toRelativePath(searchPath, cwd) : undefined}</TextBlock>
      <TextBlock title="Results" maxHeight="max-h-64">
        {toolCall.result?.content}
      </TextBlock>
    </ToolCallCard>
  );
}

function WebFetchToolCall({ toolCall, ...props }: ToolCallProps) {
  const url = (toolCall.arguments.url as string) || "Unknown URL";

  return (
    <ToolCallCard {...props} toolCall={toolCall} icon={Globe} label={url}>
      <TextBlock maxHeight="max-h-64">{toolCall.result?.content}</TextBlock>
    </ToolCallCard>
  );
}

function SqlToolCall({ toolCall, ...props }: ToolCallProps) {
  const description = (toolCall.arguments.description as string) || "SQL Query";
  const query = toolCall.arguments.query as string;

  return (
    <ToolCallCard {...props} toolCall={toolCall} icon={Database} label={description}>
      <TextBlock title="Query" maxHeight="max-h-32">
        {query}
      </TextBlock>
      <TextBlock title="Result">{toolCall.result?.content}</TextBlock>
    </ToolCallCard>
  );
}

function DefaultToolCall({ toolCall, ...props }: ToolCallProps) {
  const hasArgs = Object.keys(toolCall.arguments).length > 0;

  return (
    <ToolCallCard {...props} toolCall={toolCall} label={formatToolName(toolCall.name)}>
      <TextBlock title="Arguments" maxHeight="max-h-32">
        {hasArgs ? JSON.stringify(toolCall.arguments, null, 2) : null}
      </TextBlock>
      <TextBlock title="Result">{toolCall.result?.content}</TextBlock>
    </ToolCallCard>
  );
}

// Fallback display name for tools without a bespoke renderer: turn a snake_case
// tool name like `list_models` into "List models".
function formatToolName(name: string): string {
  const spaced = name.replace(/_/g, " ").trim();
  if (!spaced) return name;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
