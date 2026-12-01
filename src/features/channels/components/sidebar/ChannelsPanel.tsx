import { Plus } from "lucide-react";
import { ChannelAvatar } from "@channels/components/ChannelAvatar";
import { WorkingAgents } from "@channels/components/agents/WorkingAgents";
import { channelCommands } from "@channels/commands";
import { channelAttention, createChannelPane } from "@channels/model";
import { useChannels } from "@channels/useChannels";
import { CommandButton } from "@/shared/commands/CommandButton";
import { CommandMenuItems } from "@/shared/commands/CommandMenuItem";
import { SidebarList } from "@/shared/sidebar/SidebarList";
import { SidebarListItem } from "@/shared/sidebar/SidebarListItem";
import { SidebarPanel } from "@/shared/sidebar/SidebarPanel";
import { RelativeTime } from "@/shared/ui/relative-time";
import { SessionMetadataBadges } from "@sessions/components/location/SessionMetadataBadges";
import { useWorkspaceRoots } from "@workspace/hooks/layout/roots";
import { channelSidebarStatus } from "./status";
import { ChannelRequestPreview } from "./ChannelRequestPreview";

export function ChannelsPanel() {
  const { selectRoot, isOpen } = useWorkspaceRoots();
  const channels = useChannels();

  const rows = channels.map((entry) => {
    const attention = channelAttention(entry.channel, isOpen(createChannelPane(entry.channel.id)));
    return { ...entry, status: attention && channelSidebarStatus(entry.channel, attention) };
  });

  return (
    <SidebarPanel
      title="Channels"
      isExpanded
      collapsible={false}
      childrenAsContent
      fillAvailableSpace
      count={rows.length}
      activity={{
        waiting: rows.some(({ status }) => status?.kind === "waiting"),
        finished: rows.some(({ status }) => status?.kind === "finished"),
        unread: rows.some(({ status }) => status?.kind === "unread"),
        running: channels.some(({ agents }) => agents.some(({ isWorking }) => isWorking)),
      }}
      action={
        <CommandButton command="channel.create" size="icon" variant="ghost" className="h-6 w-6">
          <Plus className="h-4 w-4" />
        </CommandButton>
      }
    >
      <SidebarList
        rootClassName="h-full min-h-0 flex-1"
        className="px-3 py-2"
        emptyState={
          <p className="px-2 py-3 text-sm text-muted-foreground italic">
            Channels keep a team of agents working together.
          </p>
        }
      >
        {rows.map(({ channel, agents, status }) => {
          const { directory, request } = channel;
          const row = (
            <SidebarListItem
              key={channel.id}
              title={channel.name}
              titleContent={
                <span className="flex items-center gap-3">
                  <span>{channel.name}</span>
                  <WorkingAgents
                    working={agents
                      .filter(({ isWorking }) => isWorking)
                      .map((agent) => ({ agent }))}
                    variant="compact"
                  />
                </span>
              }
              icon={<ChannelAvatar avatar={channel.avatar} className="size-7" />}
              time={<RelativeTime date={channel.updatedAt} />}
              badge={directory ? <SessionMetadataBadges cwd={directory} /> : undefined}
              menuItems={<CommandMenuItems commands={channelCommands(channel)} />}
              status={status}
              isActive={isOpen(createChannelPane(channel.id))}
              onClick={(event) =>
                selectRoot(createChannelPane(channel.id), event.metaKey || event.ctrlKey)
              }
            />
          );
          return request ? (
            <ChannelRequestPreview key={channel.id} channelId={channel.id} request={request}>
              <div>{row}</div>
            </ChannelRequestPreview>
          ) : (
            row
          );
        })}
      </SidebarList>
    </SidebarPanel>
  );
}
