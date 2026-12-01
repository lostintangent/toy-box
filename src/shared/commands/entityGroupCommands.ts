import { Archive, ArchiveRestore, Pin, PinOff } from "lucide-react";
import type { EntityGroup } from "@/shared/entityGroup";
import type { Command } from "./command";

/**
 * Pin and Archive for an entity a list files under a shared group, named by its noun (such as
 * "session"). Choosing either again returns the entity to the list's own grouping.
 */
export function entityGroupCommands(
  noun: string,
  group: EntityGroup | undefined,
  setGroup: (group: EntityGroup) => void,
  disabled?: boolean,
): Command[] {
  const isPinned = group === "pinned";
  const isArchived = group === "archived";

  return [
    {
      id: `${noun}.pin`,
      title: isPinned ? `Unpin ${noun}` : `Pin ${noun}`,
      icon: isPinned ? PinOff : Pin,
      checked: isPinned,
      disabled,
      run: () => setGroup(isPinned ? null : "pinned"),
    },
    {
      id: `${noun}.archive`,
      title: isArchived ? `Unarchive ${noun}` : `Archive ${noun}`,
      icon: isArchived ? ArchiveRestore : Archive,
      checked: isArchived,
      disabled,
      run: () => setGroup(isArchived ? null : "archived"),
    },
  ];
}
