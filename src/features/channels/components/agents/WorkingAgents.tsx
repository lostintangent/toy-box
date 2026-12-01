import { useState } from "react";
import type { ChannelAgent } from "@channels/model";
import { SessionPreview } from "@sessions/components/SessionPreview";
import { ScrollableFade } from "@/shared/ui/scrollable-fade";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { cn } from "@/shared/utils";
import { AgentAvatar } from "./AgentAvatar";

type WorkingAgent = {
  agent: ChannelAgent;
  /** What the agent says it's working on. */
  text?: string;
};

/** Present currently working Channel agents. Waiting shows in the overview, since the lead's
 *  request already marks what the user needs to answer. */
export function WorkingAgents({
  working,
  variant = "normal",
}: {
  working: readonly WorkingAgent[];
  variant?: "normal" | "compact";
}) {
  if (working.length === 0) return null;
  const entries = [...working].sort((left, right) =>
    left.agent.name.localeCompare(right.agent.name),
  );

  if (variant === "compact") {
    return (
      <span
        role="status"
        aria-label={`${entries.map(({ agent }) => agent.name).join(", ")} ${entries.length === 1 ? "is" : "are"} working`}
      >
        <WorkingAgentAvatars entries={entries} />
      </span>
    );
  }

  return <WorkingAgentStatus entries={entries} />;
}

function WorkingAgentStatus({ entries }: { entries: readonly WorkingAgent[] }) {
  const [hoveredSessionId, setHoveredSessionId] = useState<string>();
  const selected =
    entries.find(({ agent }) => agent.id === hoveredSessionId) ??
    (entries.length === 1 ? entries[0] : undefined);
  const label =
    selected?.text ??
    (selected ? `${selected.agent.name} is working` : "Multiple agents are working");

  return (
    <div
      role="status"
      className="flex min-w-0 items-center gap-2 rounded-full px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted"
    >
      <WorkingAgentAvatars entries={entries} onHover={setHoveredSessionId} />
      <ScrollableFade className="w-fit whitespace-nowrap">
        <span className="shrink-0">{label}</span>
      </ScrollableFade>
      <WorkingDots />
    </div>
  );
}

function WorkingAgentAvatars({
  entries,
  onHover,
}: {
  entries: readonly WorkingAgent[];
  onHover?: (sessionId?: string) => void;
}) {
  return (
    <span
      className={cn(
        "flex shrink-0",
        entries.length > 1 && "-space-x-2 hover:space-x-1 focus-within:space-x-1",
      )}
    >
      {entries.map((entry) => (
        <WorkingAgentAvatar key={entry.agent.id} entry={entry} onHover={onHover} />
      ))}
    </span>
  );
}

function WorkingAgentAvatar({
  entry,
  onHover,
}: {
  entry: WorkingAgent;
  onHover?: (sessionId?: string) => void;
}) {
  const { agent, text } = entry;

  return (
    <Tooltip>
      <SessionPreview sessionId={agent.id}>
        <TooltipTrigger
          render={
            <span
              tabIndex={0}
              aria-label={agent.name}
              className="relative rounded-full transition-[margin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onMouseEnter={() => onHover?.(agent.id)}
              onMouseLeave={() => onHover?.()}
            />
          }
        >
          <AgentAvatar
            agent={agent}
            className="pointer-events-none size-6 ring-2 ring-[var(--surface-background,var(--color-panel))]"
          />
        </TooltipTrigger>
      </SessionPreview>
      <TooltipContent sideOffset={4}>
        {agent.name}
        {text ? ` · ${text}` : ""}
      </TooltipContent>
    </Tooltip>
  );
}

function WorkingDots() {
  return (
    <span className="flex shrink-0 gap-0.5" aria-hidden>
      <span className="size-1 animate-pulse rounded-full bg-current motion-reduce:animate-none" />
      <span className="size-1 animate-pulse rounded-full bg-current [animation-delay:150ms] motion-reduce:animate-none" />
      <span className="size-1 animate-pulse rounded-full bg-current [animation-delay:300ms] motion-reduce:animate-none" />
    </span>
  );
}
