import { SidebarPanel } from "@/shared/sidebar/SidebarPanel";
import type { Session } from "../../model";
import { SessionList } from "./SessionList";

export function SessionsPanel({
  isExpanded,
  onExpandedChange,
  sessions,
  emptyMessage,
}: {
  isExpanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  sessions: Session[];
  emptyMessage?: string;
}) {
  return (
    <SidebarPanel
      title="Sessions"
      isExpanded={isExpanded}
      onExpandedChange={onExpandedChange}
      count={sessions.length}
      childrenAsContent
    >
      <SessionList
        rootClassName="h-auto max-h-56"
        className="px-3 py-2"
        sessions={sessions}
        emptyMessage={emptyMessage}
      />
    </SidebarPanel>
  );
}
