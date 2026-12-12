import { Eye, Pencil, UsersRound, type LucideIcon } from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Badge } from "@/shared/ui/badge";
import type { PaneVariant } from "@/shared/panes/PaneSlots";
import { PANE_OVERLAY_BUTTON_CLASS, PANE_OVERLAY_ICON_CLASS } from "@/shared/panes/paneControls";
import type { WorkspaceFileMode } from "../../../model";
import { cn } from "@/shared/utils";

type EditorModeOption = {
  label: string;
  description: string;
  Icon: LucideIcon;
  badgeClassName: string;
  iconClassName: string;
};

const MODE_OPTIONS: Record<WorkspaceFileMode, EditorModeOption> = {
  read: {
    label: "Read",
    description: "Read-only file",
    Icon: Eye,
    badgeClassName: "border-primary/40 text-primary",
    iconClassName: "text-primary hover:text-primary",
  },
  edit: {
    label: "Edit",
    description: "Edit without notifying the agent",
    Icon: Pencil,
    badgeClassName: "border-amber-500/40 text-amber-600 dark:text-amber-400",
    iconClassName:
      "text-amber-600 hover:text-amber-600 dark:text-amber-400 dark:hover:text-amber-400",
  },
  shared: {
    label: "Shared",
    description: "Edit and notify the agent",
    Icon: UsersRound,
    badgeClassName: "border-green-500/40 text-green-600 dark:text-green-400",
    iconClassName:
      "text-green-600 hover:text-green-600 dark:text-green-400 dark:hover:text-green-400",
  },
};

/** A normal pane shows the mode as an overlay icon, and a compact pane as a labeled badge. */
export function EditorModeMenu({
  mode,
  onModeChange,
  variant,
}: {
  mode: WorkspaceFileMode;
  onModeChange: (mode: WorkspaceFileMode) => void;
  variant: PaneVariant;
}) {
  const option = MODE_OPTIONS[mode];
  const { Icon } = option;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          variant !== "normal" ? (
            <Button
              type="button"
              variant="ghost"
              aria-label={`Editor mode: ${option.label}`}
              title={option.description}
              className="h-auto rounded-full p-0 hover:bg-transparent"
            >
              <Badge
                variant="metadata"
                className={cn(
                  "h-6 md:h-5 cursor-pointer select-none rounded-full border bg-transparent px-2 md:px-1.5 text-xs transition-colors hover:bg-muted",
                  option.badgeClassName,
                )}
              >
                <Icon className={cn("h-3 w-3 shrink-0", option.iconClassName)} />
                <span>{option.label}</span>
              </Badge>
            </Button>
          ) : (
            <button
              type="button"
              aria-label={`Editor mode: ${option.label}`}
              title={option.description}
              className={cn(PANE_OVERLAY_BUTTON_CLASS, option.badgeClassName)}
            >
              <Icon className={cn(PANE_OVERLAY_ICON_CLASS, option.iconClassName)} />
            </button>
          )
        }
      />
      <DropdownMenuContent align="end" className="w-max min-w-max" finalFocus={false}>
        {(Object.entries(MODE_OPTIONS) as [WorkspaceFileMode, EditorModeOption][]).map(
          ([value, { label, description, Icon: OptionIcon }]) => (
            <DropdownMenuItem
              key={value}
              className={cn("gap-2 text-xs", mode === value && "bg-accent text-accent-foreground")}
              onClick={() => onModeChange(value)}
            >
              <OptionIcon
                className={cn(
                  "h-3.5 w-3.5",
                  mode === value ? "text-accent-foreground" : "text-muted-foreground",
                )}
              />
              <span>{label}</span>
              <span className="sr-only">{description}</span>
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
