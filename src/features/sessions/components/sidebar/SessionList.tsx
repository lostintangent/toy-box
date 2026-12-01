import { useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { groupEntities } from "@/shared/entityGroup";
import {
  SidebarList as AnimatedSidebarList,
  SidebarListHeading,
} from "@/shared/sidebar/SidebarList";
import { useWorkspaceRoots } from "@workspace/hooks/layout/roots";
import type { Session } from "../../model";
import { createSessionPane } from "../../model/panes";
import { sessionMutations } from "../../mutations";
import { selectSessionChildren, sessionQueries } from "../../queries";
import { SessionListItem } from "./SessionListItem";
import { groupSessionsByTime } from "./sessionGrouping";

type SessionListProps = {
  className?: string;
  /** Newest first. */
  sessions: Session[];
  emptyMessage?: string;
  showArchived: boolean;
};

export function SessionList({ className, sessions, emptyMessage, showArchived }: SessionListProps) {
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

  return (
    <AnimatedSidebarList
      rootClassName="min-h-40 flex-1"
      className={className}
      emptyState={
        <p className="text-center text-muted-foreground py-8 italic">
          {emptyMessage || "No sessions yet. Create one to get started."}
        </p>
      }
    >
      {sections.flatMap(({ title, entities }) => [
        title && (
          <SidebarListHeading key={`section:${title}`} title={title} count={entities.length} />
        ),
        ...entities.map((session) => renderSession(session)),
      ])}
    </AnimatedSidebarList>
  );
}
