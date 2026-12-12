import { useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { CommandButton } from "@/shared/commands/CommandButton";
import { groupEntities } from "@/shared/entityGroup";
import {
  SidebarList as AnimatedSidebarList,
  SidebarListHeading,
} from "@/shared/sidebar/SidebarList";
import { SidebarPanel } from "@/shared/sidebar/SidebarPanel";
import { useWorkspaceRoots } from "@workspace/hooks/layout/roots";
import type { Session } from "../../model";
import { sessionAttention } from "../../model/activity";
import { createSessionPane } from "../../model/panes";
import { sessionMutations } from "../../mutations";
import { selectSessionChildren, sessionQueries } from "../../queries";
import { useSessionsActivity } from "../../useSessionActivity";
import { SessionListItem } from "./SessionListItem";
import { groupSessionsByTime } from "./sessionGrouping";

type SessionListProps = {
  /** Newest first. */
  sessions: Session[];
  emptyMessage?: string;
  showArchived: boolean;
  /** Lists the sessions in a collapsible panel, while Channels is the sidebar's primary entity. */
  panel?: { isExpanded: boolean; onExpandedChange: (expanded: boolean) => void };
};

export function SessionList({ sessions, emptyMessage, showArchived, panel }: SessionListProps) {
  const { selectRoot, isOpen } = useWorkspaceRoots();
  const { data: childrenByParent } = useQuery({
    ...sessionQueries.catalog,
    select: selectSessionChildren,
  });
  const { mutate: setGroup } = useMutation(sessionMutations.setGroup());
  const [now] = useState(() => new Date());
  const sections = groupEntities(sessions, {
    groupRest: (rest) => groupSessionsByTime(rest, now),
    showArchived,
  });

  // An archived session is out of the user's way, so the collapsed panel neither counts nor marks it.
  const listed = sessions.filter(({ group }) => group !== "archived");
  const activity = useSessionsActivity(
    (activities) =>
      panel && {
        waiting: listed.some(({ id }) => activities[id]?.status === "waiting"),
        unread: listed.some(
          ({ id }) =>
            sessionAttention(activities[id]?.status, isOpen(createSessionPane(id))) === "unread",
        ),
        running: sessions.some(({ id }) => activities[id]?.status === "running"),
      },
  );

  function handleSessionSelect(sessionId: string, toggleInWorkspace: boolean) {
    selectRoot(createSessionPane(sessionId), toggleInWorkspace);
  }

  function renderSession(session: Session, isChild = false): ReactNode {
    const children = childrenByParent?.[session.id] ?? [];
    return (
      <SessionListItem
        key={`session:${session.id}`}
        session={session}
        onSelect={handleSessionSelect}
        setGroup={isChild ? undefined : (group) => setGroup({ sessionId: session.id, group })}
        isActive={isOpen(createSessionPane(session.id))}
        childCount={children.length}
        renderChildren={
          children.length > 0
            ? () =>
                [...children]
                  .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime())
                  .map((child) => <li key={child.id}>{renderSession(child, true)}</li>)
            : undefined
        }
      />
    );
  }

  const rows = sections.flatMap(({ title, entities }) => [
    title && <SidebarListHeading key={`section:${title}`} title={title} count={entities.length} />,
    ...entities.map((session) => renderSession(session)),
  ]);
  const empty = emptyMessage || "No sessions yet. Create one to get started.";

  return panel ? (
    <SidebarPanel
      {...panel}
      title="Sessions"
      activity={activity}
      action={
        <CommandButton command="session.create" size="icon" variant="ghost" className="h-6 w-6">
          <Plus className="h-4 w-4" />
        </CommandButton>
      }
      emptyMessage={empty}
      count={listed.length}
    >
      {rows}
    </SidebarPanel>
  ) : (
    <AnimatedSidebarList
      rootClassName="min-h-40 flex-1"
      className="px-3 py-2"
      emptyState={<p className="text-center text-muted-foreground py-8 italic">{empty}</p>}
    >
      {rows}
    </AnimatedSidebarList>
  );
}
