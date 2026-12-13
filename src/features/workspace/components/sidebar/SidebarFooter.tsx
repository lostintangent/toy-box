import type { ReactNode } from "react";
import { Separator } from "@/shared/ui/separator";
import { BrowseMenu, HyperMenu, TerminalToggle } from "./SidebarActions";

export function SidebarFooter({
  leadingSlot,
}: {
  /** The row's first item: an action that survives collapse, or a spacer holding its place. */
  leadingSlot?: ReactNode;
}) {
  return (
    <div className="pt-3 md:pb-3 px-2.5 border-t flex items-center justify-between">
      <div className="flex items-center gap-2">
        {leadingSlot}
        <Separator
          orientation="vertical"
          className="h-4! w-px! bg-muted-foreground/50! mx-1 translate-y-px"
        />
        <span className="font-bold text-foreground">{import.meta.env.VITE_APP_TITLE}</span>
      </div>
      <div className="flex items-center gap-3">
        <HyperMenu side="top" />
        <BrowseMenu side="top" />
        <TerminalToggle />
      </div>
    </div>
  );
}
