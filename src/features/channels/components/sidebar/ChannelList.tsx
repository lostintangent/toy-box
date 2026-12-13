import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { ChannelAvatar } from "@channels/components/ChannelAvatar";
import { WorkingAgents } from "@channels/components/agents/WorkingAgents";
import { channelCommands } from "@channels/commands";
import { channelAttention, createChannelPane } from "@channels/model";
import { channelMutations } from "@channels/mutations";
import { useChannels } from "@channels/useChannels";
import { CommandButton } from "@/shared/commands/CommandButton";
import { CommandMenuItems } from "@/shared/commands/CommandMenuItem";
import { groupEntities } from "@/shared/entityGroup";
import { SidebarList, SidebarListHeading } from "@/shared/sidebar/SidebarList";
import {
  SidebarListItemAction,
  SidebarListItemButton,
  SidebarListItemLayout,
} from "@/shared/sidebar/SidebarListItem";
import { SidebarPanel } from "@/shared/sidebar/SidebarPanel";
import { RelativeTime } from "@/shared/ui/relative-time";
import { SessionLocationBadge } from "@sessions/components/location/SessionLocationBadge";
import { useWorkspaceRoots } from "@workspace/hooks/layout/roots";
import { channelSidebarStatus } from "./status";
import { ChannelInboxCard } from "./ChannelInboxCard";

export function ChannelList({
  showArchived,
  query = "",
  panel,
}: {
  showArchived: boolean;
  /** Narrows the channels by name, keeping pins, while Channels is the sidebar's primary entity. */
  query?: string;
  /** Lists the channels in a collapsible panel, while Sessions is the sidebar's primary entity. */
  panel?: { isExpanded: boolean; onExpandedChange: (expanded: boolean) => void };
}) {
  const { selectRoot, isOpen } = useWorkspaceRoots();
  const channels = useChannels();
  const { mutate: setGroup } = useMutation(channelMutations.setGroup());
  const match = query.trim().toLowerCase();

  // While a channel's inbox is open, rows keep their order, so the one you're answering stays put.
  // Moving to another row's inbox hands the hold over, so the closing one can't release it.
  const [held, setHeld] = useState<{ id: string; order: readonly string[] }>();
  const entries = channels.map((entry) => {
    const attention = channelAttention(entry.channel, isOpen(createChannelPane(entry.channel.id)));
    return {
      ...entry,
      group: entry.channel.group,
      status: attention && channelSidebarStatus(entry.channel, attention),
    };
  });
  // A channel that appears meanwhile goes after the held ones.
  const rank = (order: readonly string[], id: string) => order.indexOf(id) + 1 || order.length + 1;
  const rows = held
    ? entries.sort(
        (left, right) => rank(held.order, left.channel.id) - rank(held.order, right.channel.id),
      )
    : entries;

  function renderRow({ channel, agents, status }: (typeof rows)[number]) {
    const { directory } = channel;
    const isActive = isOpen(createChannelPane(channel.id));
    return (
      <SidebarListItemLayout
        key={channel.id}
        isActive={isActive}
        action={
          <SidebarListItemAction title={channel.name} status={status} menuDisabled={false}>
            <CommandMenuItems
              commands={channelCommands(channel, (group) => setGroup({ channel, group }))}
            />
          </SidebarListItemAction>
        }
      >
        <ChannelInboxCard
          channel={channel}
          onOpenChange={(open) =>
            setHeld((current) =>
              open
                ? { id: channel.id, order: rows.map((row) => row.channel.id) }
                : current?.id === channel.id
                  ? undefined
                  : current,
            )
          }
        >
          <SidebarListItemButton
            title={channel.name}
            group={channel.group}
            titleContent={
              <span className="flex items-center gap-3">
                <span>{channel.name}</span>
                <WorkingAgents
                  working={agents.filter(({ isWorking }) => isWorking).map((agent) => ({ agent }))}
                  variant="compact"
                />
              </span>
            }
            icon={<ChannelAvatar avatar={channel.avatar} className="size-7" />}
            time={<RelativeTime date={channel.updatedAt} />}
            badge={directory ? <SessionLocationBadge cwd={directory} /> : undefined}
            isActive={isActive}
            onClick={(event) =>
              selectRoot(createChannelPane(channel.id), event.metaKey || event.ctrlKey)
            }
          />
        </ChannelInboxCard>
      </SidebarListItemLayout>
    );
  }

  const list = groupEntities(
    rows.filter(
      ({ channel, group }) => group === "pinned" || channel.name.toLowerCase().includes(match),
    ),
    { showArchived, groupRest: (rest) => [{ title: "Recent", entities: rest }] },
  ).flatMap(({ title, entities }) => [
    title && <SidebarListHeading key={`section:${title}`} title={title} count={entities.length} />,
    ...entities.map(renderRow),
  ]);
  const empty = match
    ? "No channels match your filter"
    : "Channels keep a team of agents working together.";

  // An archived channel is out of the user's way, so the collapsed panel neither counts nor marks it.
  const listed = rows.filter(({ group }) => group !== "archived");

  return panel ? (
    <SidebarPanel
      {...panel}
      title="Channels"
      activity={{
        waiting: listed.some(({ status }) => status?.kind === "waiting"),
        finished: listed.some(({ status }) => status?.kind === "finished"),
        unread: listed.some(({ status }) => status?.kind === "unread"),
        running: channels.some(({ agents }) => agents.some(({ isWorking }) => isWorking)),
      }}
      action={
        <CommandButton command="channel.create" size="icon" variant="ghost" className="h-6 w-6">
          <Plus className="h-4 w-4" />
        </CommandButton>
      }
      emptyMessage={empty}
      count={listed.length}
    >
      {list}
    </SidebarPanel>
  ) : (
    <SidebarList
      rootClassName="min-h-40 flex-1"
      className="px-3 py-2"
      emptyState={<p className="text-center text-muted-foreground py-8 italic">{empty}</p>}
    >
      {list}
    </SidebarList>
  );
}
