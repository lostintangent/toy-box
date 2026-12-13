import type { ReactNode } from "react";
import { useProviders } from "@providers/useProviders";
import { Filter, X } from "lucide-react";
import { Badge } from "@/shared/ui/badge";
import { Input } from "@/shared/ui/input";
import { cn } from "@/shared/utils";
import { useLayoutPref } from "@workspace/hooks/layout/layoutPrefs";
import { useUpdateWorkspaceSetting, useWorkspaceSelector } from "@workspace/hooks/state";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { InboxButton, SidebarSplitButton } from "./SidebarActions";

export function SidebarHeader({
  leadingSlot,
  query,
  onQueryChange,
  count,
}: {
  /** The row's first item: an action that survives collapse, or a spacer holding its place. */
  leadingSlot?: ReactNode;
  query: string;
  onQueryChange: (query: string) => void;
  /** How many of the primary entity there are, outside Archived. */
  count: number;
}) {
  const { providers, hasModels } = useProviders();
  const [hiddenProviders, setHiddenProviders] = useLayoutPref("hiddenProviders");
  const [showExternalSessions, setShowExternalSessions] = useLayoutPref("showExternalSessions");
  const [showArchived, setShowArchived] = useLayoutPref("showArchived");
  const primaryEntity = useWorkspaceSelector((workspace) => workspace.settings.primaryEntity);
  const updateSetting = useUpdateWorkspaceSetting();
  const isFiltering = hiddenProviders.length > 0 || !showExternalSessions;

  return (
    <div
      className="pt-0 md:pt-3 pb-3 px-2.5 border-b flex items-center gap-2"
      suppressHydrationWarning
    >
      {leadingSlot}
      <div className="relative flex-1">
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={!providers.some((provider) => provider.enabled)}
            render={
              <button
                className={cn(
                  "absolute left-2 top-1/2 -translate-y-1/2 flex items-center hover:text-foreground disabled:pointer-events-none disabled:opacity-50",
                  isFiltering ? "text-foreground" : "text-muted-foreground",
                )}
                aria-label={isFiltering ? "Filter sessions (some hidden)" : "Filter sessions"}
                suppressHydrationWarning
              />
            }
          >
            <Filter className="h-4 w-4" />
            {isFiltering && (
              <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-accent" />
            )}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup
              value={primaryEntity}
              onValueChange={(value) => updateSetting("primaryEntity", value)}
            >
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                Primary Panel
              </DropdownMenuLabel>
              <DropdownMenuRadioItem value="sessions">Sessions</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="channels">Channels</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                Model Providers
              </DropdownMenuLabel>
              {providers
                .filter((provider) => provider.enabled)
                .map(({ id, name }) => (
                  <DropdownMenuCheckboxItem
                    key={id}
                    checked={!hiddenProviders.includes(id)}
                    onCheckedChange={(checked) =>
                      setHiddenProviders(
                        checked
                          ? hiddenProviders.filter((provider) => provider !== id)
                          : [...hiddenProviders, id],
                      )
                    }
                  >
                    {name}
                  </DropdownMenuCheckboxItem>
                ))}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={showExternalSessions}
              onCheckedChange={setShowExternalSessions}
            >
              Show external sessions
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={showArchived} onCheckedChange={setShowArchived}>
              Show archived
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Input
          disabled={!hasModels}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={`Filter ${primaryEntity}`}
          className="h-8 pl-8 pr-8"
        />
        {query ? (
          <button
            disabled={!hasModels}
            onClick={() => onQueryChange("")}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            aria-label="Clear filter"
            suppressHydrationWarning
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          <Badge
            variant="count"
            className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2"
            suppressHydrationWarning
          >
            {count}
          </Badge>
        )}
      </div>
      <InboxButton />
      <SidebarSplitButton />
    </div>
  );
}
