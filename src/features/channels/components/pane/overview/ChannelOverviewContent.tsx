import { useRef, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  ChevronRight,
  Clock3,
  FileMinus,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Trash2,
  UserMinus,
} from "lucide-react";
import { AgentEditor } from "@channels/components/agents/AgentEditor";
import { AgentItem } from "@channels/components/agents/AgentItem";
import {
  channelArtifactsNewestFirst,
  channelTasksDiff,
  type Channel,
  type ChannelArtifact,
  type ChannelMember,
  type ChannelRoutine,
} from "@channels/model";
import { channelMutations } from "@channels/mutations";
import { OpenFileDialog } from "@files/components/browser/OpenFileDialog";
import { useRevealFile } from "@files/useRevealFile";
import { ArtifactPill } from "@sessions/components/outputs/ArtifactPill";
import { SessionLocationBadge } from "@sessions/components/location/SessionLocationBadge";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Checklist } from "@/shared/ui/checklist";
import { DestructiveConfirmationDialog } from "@/shared/dialogs/DestructiveConfirmationDialog";
import { openDialog } from "@/shared/dialogs/DialogHost";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { CollapsibleSection } from "@/shared/ui/section-heading";
import { RelativeTime } from "@/shared/ui/relative-time";
import { ScrollableFade } from "@/shared/ui/scrollable-fade";
import { ShowMore, useShowMore } from "@/shared/ui/show-more";
import { nextCronOccurrence } from "@/shared/cron";
import { useMinuteClock } from "@/shared/hooks/useMinuteClock";
import { cn } from "@/shared/utils";
import { useChannelPane } from "../ChannelPaneContext";
import { channelTaskItems, channelTasksStarted, TaskDiff } from "../channelTaskItems";
import { WorkspacePreview } from "@sessions/components/outputs/WorkspacePreview";

/** What the overview shows: the Channel's context, team members, tasks, artifacts, and routines. */
export function ChannelOverviewContent({
  channel,
  artifacts,
  routines,
  onDismiss,
}: {
  channel: Channel;
  artifacts: ChannelArtifact[];
  routines: ChannelRoutine[];
  /** Runs before an action that leaves the overview, so a sheet gets out of its way. */
  onDismiss: () => void;
}) {
  const { lead, members, agents, presence, mention } = useChannelPane();
  const revealFile = useRevealFile();
  // Removing an artifact unshares it from the channel; the file stays.
  const { mutate: removeArtifact } = useMutation(channelMutations.removeArtifact(channel.id));
  const [inProgressOnly, setInProgressOnly] = useState(false);
  const [workingOnly, setWorkingOnly] = useState(false);
  const showLead = !workingOnly || presence[lead.id]?.state === "working";
  const visibleMembers = members
    .filter((member) => !workingOnly || presence[member.id]?.state === "working")
    .sort((left, right) => left.name.localeCompare(right.name));
  const completedCount = channel.tasks.filter(({ status }) => status === "done").length;
  const diff = channelTasksDiff(channel.tasks);
  // One clock serves the team's wake countdowns and the tasks' elapsed times.
  const now = useMinuteClock(
    channelTasksStarted(channel.tasks) ||
      Object.values(presence).some((agent) => agent.state === "waiting" && agent.wakeAt),
  );
  const taskItems = channelTaskItems(
    { tasks: channel.tasks, owners: agents, artifacts, onArtifactOpen: openArtifact },
    now,
  );

  function openArtifact(artifact: ChannelArtifact) {
    onDismiss();
    revealFile(artifact.file);
  }

  function addAgent() {
    onDismiss();
    mention();
  }

  function browseDirectory() {
    onDismiss();
    openDialog((dialog) => <OpenFileDialog {...dialog} directory={channel.directory} />);
  }

  function editMember(member: ChannelMember) {
    onDismiss();
    openDialog((dialog) => <AgentEditor {...dialog} agent={member} />);
  }

  function removeMember(member: ChannelMember) {
    onDismiss();
    openDialog((dialog) => (
      <DestructiveConfirmationDialog
        {...dialog}
        title={`Remove ${member.name}?`}
        description={`This removes ${member.name} from #${channel.name} and deletes their private channel session. Their messages and reactions remain attributed to Deleted agent.`}
        confirmLabel="Remove"
        mutation={channelMutations.removeMember(member.id)}
      />
    ));
  }

  return (
    <ScrollableFade axis="vertical" rootClassName="min-h-0 flex-1 bg-panel">
      <div className="space-y-6 p-4 [&>section+section]:border-t [&>section+section]:pt-6">
        <div className="space-y-3">
          {channel.purpose ? (
            <ChannelPurpose purpose={channel.purpose} />
          ) : (
            <p className="text-sm leading-relaxed text-muted-foreground italic">
              No purpose defined yet.
            </p>
          )}
          {channel.directory && (
            <button
              type="button"
              aria-label={`Browse ${channel.directory}`}
              className="flex max-w-full rounded-full outline-none transition-opacity hover:opacity-75 focus-visible:ring-2 focus-visible:ring-ring"
              onClick={browseDirectory}
            >
              <SessionLocationBadge cwd={channel.directory} />
            </button>
          )}
          {channel.preview && (
            <WorkspacePreview preview={channel.preview} variant="row" onOpen={onDismiss} />
          )}
        </div>

        <CollapsibleSection
          title="Team members"
          badge={agents.length}
          badgeToggle={{
            label: `Show only working agents (${agents.length} total)`,
            pressed: workingOnly,
            onToggle: () => setWorkingOnly((current) => !current),
          }}
        >
          {showLead || visibleMembers.length > 0 ? (
            <div role="list" aria-label={`Team members in #${channel.name}`}>
              {showLead && (
                <AgentItem agent={lead} now={now} action={<RowMenu name={lead.name} />} />
              )}
              {visibleMembers.map((member) => (
                <AgentItem
                  key={member.id}
                  agent={member}
                  now={now}
                  action={
                    <RowMenu name={member.name}>
                      <DropdownMenuItem onClick={() => editMember(member)}>
                        <Pencil /> Edit member
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onClick={() => removeMember(member)}>
                        <UserMinus /> Remove from channel
                      </DropdownMenuItem>
                    </RowMenu>
                  }
                />
              ))}
            </div>
          ) : (
            <p className="py-1 text-sm text-muted-foreground italic">No agents are working.</p>
          )}
          <button
            type="button"
            className="flex w-full items-center gap-2.5 py-1 text-left text-xs text-muted-foreground hover:text-foreground"
            onClick={addAgent}
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-dashed border-current/40">
              <Plus className="size-3" />
            </span>
            Add an agent
          </button>
        </CollapsibleSection>

        <CollapsibleSection
          title="Task list"
          badge={`${completedCount}/${channel.tasks.length}`}
          detail={diff && <TaskDiff diff={diff} />}
          badgeToggle={{
            label: `Show only in-progress tasks (${completedCount} of ${channel.tasks.length} complete)`,
            pressed: inProgressOnly,
            onToggle: () => setInProgressOnly((current) => !current),
          }}
        >
          <Checklist
            items={taskItems}
            filter={inProgressOnly ? "inProgress" : "none"}
            className="text-sm"
            emptyMessage={inProgressOnly ? "No tasks in progress." : "No tasks yet."}
          />
        </CollapsibleSection>

        <CollapsibleSection title="Artifacts" badge={artifacts.length}>
          {artifacts.length > 0 ? (
            <div role="list" aria-label={`Artifacts in #${channel.name}`} className="space-y-2">
              {channelArtifactsNewestFirst(artifacts).map((artifact) => (
                <div key={artifact.id} role="listitem" className="flex items-center gap-2">
                  <ArtifactPill
                    file={artifact.file}
                    label={artifact.title}
                    detail={
                      <RelativeTime className="text-muted-foreground" date={artifact.sharedAt} />
                    }
                    className="min-w-0 flex-1 text-foreground"
                    onClick={() => openArtifact(artifact)}
                  />
                  <RowMenu name={artifact.title}>
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() => removeArtifact(artifact.id)}
                    >
                      <FileMinus /> Remove from channel
                    </DropdownMenuItem>
                  </RowMenu>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground italic">No artifacts shared yet.</p>
          )}
        </CollapsibleSection>

        <CollapsibleSection title="Routines" badge={routines.length}>
          {routines.length > 0 ? (
            <div role="list" aria-label={`Routines in #${channel.name}`} className="space-y-2">
              {routines.map((routine) => (
                <RoutineItem key={routine.id} channelId={channel.id} routine={routine} />
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground italic">No routines scheduled yet.</p>
          )}
        </CollapsibleSection>
      </div>
    </ScrollableFade>
  );
}

/** A routine's title and next run, expanding to its prompt. Only the lead adds or changes one;
 *  you can run or delete it. */
function RoutineItem({ channelId, routine }: { channelId: string; routine: ChannelRoutine }) {
  const { mutate: runRoutine } = useMutation(channelMutations.runRoutine(channelId));
  const { mutate: deleteRoutine } = useMutation(channelMutations.deleteRoutine(channelId));
  const [now] = useState(() => new Date());

  return (
    <div role="listitem" className="flex items-start gap-2 text-sm">
      <details className="group min-w-0 flex-1">
        <summary className="flex cursor-pointer list-none items-start gap-2 [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
          />
          <span className="flex min-w-0 flex-col items-start gap-1">
            <span className="text-foreground/90">{routine.title}</span>
            <Badge variant="metadata" title={routine.schedule}>
              <Clock3 className="h-3 w-3 shrink-0" />
              <RelativeTime date={nextCronOccurrence(routine.schedule, now)} />
            </Badge>
          </span>
        </summary>
        <p className="mt-1.5 ml-5.5 whitespace-pre-wrap text-xs text-muted-foreground">
          {routine.prompt}
        </p>
      </details>
      <RowMenu name={routine.title}>
        <DropdownMenuItem onClick={() => runRoutine(routine.id)}>
          <Play /> Run routine
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => deleteRoutine(routine.id)}>
          <Trash2 /> Delete routine
        </DropdownMenuItem>
      </RowMenu>
    </div>
  );
}

/** The purpose, clamped to three lines until the reader expands it. */
function ChannelPurpose({ purpose }: { purpose: string }) {
  const textRef = useRef<HTMLParagraphElement>(null);
  const { collapsed, toggle } = useShowMore(textRef, purpose);

  return (
    <div>
      <p
        ref={textRef}
        className={cn(
          "whitespace-pre-wrap text-sm leading-relaxed text-foreground/90",
          collapsed && "line-clamp-3",
        )}
      >
        {purpose}
      </p>
      {toggle && <ShowMore {...toggle} />}
    </div>
  );
}

/** A row's "⋯" menu. The lead can't be edited or removed, so its menu has no actions and stays
 *  disabled, keeping every row the same shape. */
function RowMenu({ name, children }: { name: string; children?: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={!children}
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
            aria-label={`Actions for ${name}`}
            title={`Actions for ${name}`}
          />
        }
      >
        <MoreHorizontal />
      </DropdownMenuTrigger>
      {children && <DropdownMenuContent align="end">{children}</DropdownMenuContent>}
    </DropdownMenu>
  );
}
