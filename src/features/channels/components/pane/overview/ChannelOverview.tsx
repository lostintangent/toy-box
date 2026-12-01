import { useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { Hash, MoreHorizontal, PanelRight, PanelRightClose, PanelRightDashed } from "lucide-react";
import { channelCommands } from "@channels/commands";
import { ChannelAvatar } from "@channels/components/ChannelAvatar";
import type { Channel, ChannelArtifact, ChannelRoutine } from "@channels/model";
import { channelMutations } from "@channels/mutations";
import { channelQueries } from "@channels/queries";
import { useLayoutPref } from "@workspace/hooks/layout/layoutPrefs";
import { CommandMenuItems } from "@/shared/commands/CommandMenuItem";
import { PaneActions, type PaneVariant } from "@/shared/panes/PaneSlots";
import { PANE_OVERLAY_BUTTON_CLASS, PANE_OVERLAY_ICON_CLASS } from "@/shared/panes/paneControls";
import { Button } from "@/shared/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/shared/ui/sheet";
import { ChannelOverviewContent } from "./ChannelOverviewContent";

const OVERVIEW_WIDTH = 320;

/** Closed, open over the transcript as a sheet, or docked beside it, which the layout remembers. */
type OverviewPresentation = "closed" | "sheet" | "docked";

/** The Channel's current purpose, progress, shared work, and roster. */
export function ChannelOverview({
  channel,
  artifacts,
  routines,
  variant,
  actions,
}: {
  channel: Channel;
  artifacts: ChannelArtifact[];
  routines: ChannelRoutine[];
  variant: PaneVariant;
  /** The pane's other actions, which precede the overview's trigger and give way to it when docked. */
  actions?: ReactNode;
}) {
  const [channelOverviewDocked, setChannelOverviewDocked] = useLayoutPref("channelOverviewDocked");
  const overviewRef = useRef<HTMLDivElement>(null);
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const canDock = variant === "normal";
  const isDocked = canDock && channelOverviewDocked;
  const openLabel = `Open #${channel.name} overview`;
  const trigger = canDock ? (
    <button
      type="button"
      aria-label={openLabel}
      title={openLabel}
      className={PANE_OVERLAY_BUTTON_CLASS}
    >
      <Hash className={PANE_OVERLAY_ICON_CLASS} />
    </button>
  ) : (
    <Button type="button" variant="ghost" size="icon-sm" aria-label={openLabel} title={openLabel}>
      <Hash />
    </Button>
  );

  function present(presentation: OverviewPresentation) {
    // Only a pane that can dock remembers it, so a compact overview never changes the dock.
    if (canDock) setChannelOverviewDocked(presentation === "docked");
    setIsSheetOpen(presentation === "sheet");
  }

  // Acting from the sheet dismisses it, while a docked rail stays put.
  function closeSheet() {
    setIsSheetOpen(false);
  }

  // Its commands act on the catalog entry, which alone knows its group.
  const { data: entry } = useQuery({
    ...channelQueries.list,
    select: ({ channels }) => channels.find(({ id }) => id === channel.id),
  });
  const { mutate: setGroup } = useMutation(channelMutations.setGroup());
  // The Channel's commands open dialogs, which a sheet left open would sit over.
  const commands = (
    entry ? channelCommands(entry, (group) => setGroup({ channel: entry, group })) : []
  ).map((action) => ({
    ...action,
    run: () => {
      closeSheet();
      return action.run();
    },
  }));

  const channelMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Channel actions"
            title="Channel actions"
          />
        }
      >
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <CommandMenuItems commands={commands} />
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const overviewContent = (
    <ChannelOverviewContent
      channel={channel}
      artifacts={artifacts}
      routines={routines}
      onDismiss={closeSheet}
    />
  );

  return (
    <>
      <PaneActions>
        {!isDocked && (
          <>
            {actions}
            <Sheet open={isSheetOpen} onOpenChange={setIsSheetOpen}>
              <SheetTrigger render={trigger} />
              <SheetContent
                ref={overviewRef}
                initialFocus={overviewRef}
                showCloseButton={false}
                style={canDock ? { width: OVERVIEW_WIDTH } : undefined}
                className="w-[92%] gap-0 overflow-hidden p-0 sm:max-w-md"
              >
                <OverviewHeader
                  avatar={channel.avatar}
                  title={<SheetTitle>{channel.name}</SheetTitle>}
                  menu={channelMenu}
                  canDock={canDock}
                  isDocked={isDocked}
                  onPresent={present}
                />
                {overviewContent}
              </SheetContent>
            </Sheet>
          </>
        )}
      </PaneActions>

      {/* Closing animates the rail. Switching to the Sheet replaces it immediately. */}
      {!isSheetOpen && (
        <AnimatePresence>
          {isDocked && (
            <m.aside
              key="channel-overview"
              aria-label={`#${channel.name} overview`}
              style={{ width: OVERVIEW_WIDTH }}
              exit={{ opacity: 0, width: 0 }}
              transition={{ duration: 0.2, ease: "easeInOut" }}
              className="col-start-2 row-span-2 row-start-1 min-h-0 overflow-hidden"
            >
              <div
                className="flex h-full flex-col border-l bg-background"
                style={{ width: OVERVIEW_WIDTH }}
              >
                <OverviewHeader
                  avatar={channel.avatar}
                  title={<h2 className="font-semibold text-foreground">{channel.name}</h2>}
                  menu={channelMenu}
                  canDock={canDock}
                  isDocked={isDocked}
                  onPresent={present}
                />
                {overviewContent}
              </div>
            </m.aside>
          )}
        </AnimatePresence>
      )}
    </>
  );
}

/** The title and actions, the same whether the overview is a sheet or docked. */
function OverviewHeader({
  avatar,
  title,
  menu,
  canDock,
  isDocked,
  onPresent,
}: {
  avatar: Channel["avatar"];
  title: ReactNode;
  menu: ReactNode;
  canDock: boolean;
  isDocked: boolean;
  onPresent: (presentation: OverviewPresentation) => void;
}) {
  const dockLabel = isDocked ? "Undock overview" : "Dock overview";

  return (
    <div className="flex items-center gap-2 border-b px-2.5 py-3">
      <ChannelAvatar avatar={avatar} className="size-6" />
      <div className="min-w-0 flex-1">{title}</div>
      <div className="flex shrink-0 items-center">
        {menu}
        {canDock && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={dockLabel}
            title={dockLabel}
            // Undocking keeps the overview open, as a sheet.
            onClick={() => onPresent(isDocked ? "sheet" : "docked")}
          >
            {isDocked ? <PanelRightDashed /> : <PanelRight />}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Close overview"
          title="Close overview"
          onClick={() => onPresent("closed")}
        >
          <PanelRightClose />
        </Button>
      </div>
    </div>
  );
}
