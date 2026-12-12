import { Markdown } from "@/shared/ui/markdown";
import { StickToBottom } from "use-stick-to-bottom";
import { RunningIndicator } from "@/shared/ui/running-indicator";
import { Layers } from "lucide-react";
import type { SessionStatus } from "../../model";

const STATUS_LABELS: Record<Exclude<SessionStatus, "idle">, string> = {
  thinking: "Thinking",
  retrying: "Retrying",
  compacting: "Compacting",
  reasoning: "Reasoning",
  responding: "Responding",
  background: "Background tasks running",
};

export function StatusIndicator({ status }: { status: Exclude<SessionStatus, "idle"> }) {
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      {status === "background" ? (
        <Layers aria-hidden className="h-4 w-4" />
      ) : (
        <RunningIndicator className="h-4 w-4" />
      )}
      <span className="italic">{STATUS_LABELS[status]}</span>
    </div>
  );
}

export function ReasoningDisplay({ content }: { content: string }) {
  return (
    <StickToBottom
      className="rounded-lg border border-border/50 bg-secondary-background"
      resize="smooth"
    >
      <StickToBottom.Content className="p-3" scrollClassName="!h-auto max-h-32">
        <Markdown
          mode="streaming"
          isAnimating={true}
          className="text-xs text-muted-foreground italic"
        >
          {content}
        </Markdown>
      </StickToBottom.Content>
    </StickToBottom>
  );
}
