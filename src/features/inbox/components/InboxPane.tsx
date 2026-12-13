import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { useMutation } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import { Inbox as InboxIcon, ListTodo } from "lucide-react";
import { AnimatePresence, useIsPresent, useReducedMotionConfig } from "motion/react";
import * as m from "motion/react-m";
import { ChannelAvatar } from "@channels/components/ChannelAvatar";
import { ChannelInbox } from "@channels/components/ChannelInbox";
import { SessionComposer } from "@sessions/components/composer/SessionComposer";
import { useDirectorySelection } from "@sessions/components/location/useDirectorySelection";
import { useModels } from "@providers/useModels";
import { useWorkspaceSelector } from "@workspace/hooks/state";
import { useWorkspaceSurface } from "@workspace/hooks/layout/surface";
import { sessionMutations } from "@sessions/mutations";
import type { ComposerMessage } from "@/shared/composers/useComposerDraft";
import { InboxItem } from "@/shared/messages/InboxItem";
import { ScrollableFade } from "@/shared/ui/scrollable-fade";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { cn, preferredScrollBehavior } from "@/shared/utils";
import { INBOX_PANE } from "../model";
import { inboxMutations } from "../mutations";
import { createInboxWorkPane, type InboxWork } from "../queries";
import { useInbox } from "../useInbox";
import { ToyBots, type Ink } from "@/shared/toy-bots/ToyBots";
import { InboxEntries } from "./InboxEntries";

/** Requests leaving the composer and fanning out to their routes. */
const DISPATCH_INKS: Ink[] = [
  { color: "var(--accent)", home: { x: -36, y: 4 }, drift: { x: -56, y: -40 } },
  { color: "var(--accent)", home: { x: 36, y: 4 }, drift: { x: 56, y: -40 } },
];

/** The Tasks tab, which owns the composer. Every other tab is a channel's, by its id. */
const WORK_TAB = "inbox";

const MotionScrollableFade = m.create(ScrollableFade);

/** Starts work without opening a client stream, and lists what came back. Run dispatches an Inbox
 *  task; Send leaves an ordinary new session in the normal list. */
export function InboxPane({ onFocusPane }: { onFocusPane?: (paneId: string) => void }) {
  const { mutateAsync: dispatchTask } = useMutation(inboxMutations.dispatchTask());
  const { mutateAsync: startSession } = useMutation(sessionMutations.startSession());
  const { panePublications } = useWorkspaceSurface();
  const defaultUseWorktree = useWorkspaceSelector((workspace) => workspace.settings.useWorktree);
  const { models, hasModels, defaultModel, setDefaultModel } = useModels();
  const linkedPane = useSelector(
    panePublications,
    (linkedPanes) => linkedPanes[INBOX_PANE.id]?.[0],
  );
  const { directory, ...directorySelection } = useDirectorySelection();
  const [useWorktree, setUseWorktree] = useState(defaultUseWorktree);

  // Tasks leads the tabs whenever a channel has something for you. A tab you pick or work in holds;
  // otherwise the Inbox opens on the first with something in it, or on Tasks.
  const [picked, setPicked] = useState<string>();
  const { channels, work } = useInbox({ selected: picked, linked: linkedPane?.id });
  const tabs = channels.length ? [undefined, ...channels] : [];
  const selected =
    picked === WORK_TAB
      ? undefined
      : (channels.find(({ channel }) => channel.id === picked) ??
        (work.length ? undefined : channels[0]));
  const selectedId = selected?.channel.id ?? WORK_TAB;
  const order = tabs.map((tab) => tab?.channel.id ?? WORK_TAB).join();

  // The Inbox picks tabs on its own too, so bring the selected one into a strip that scrolls.
  const strip = useRef<HTMLElement>(null);
  useEffect(() => {
    const list = strip.current;
    const active = list?.querySelector<HTMLElement>("[aria-pressed=true]:not(:disabled)");
    if (!list || !active) return;
    const { offsetLeft: left, offsetWidth: width } = active;
    if (left >= list.scrollLeft && left + width <= list.scrollLeft + list.clientWidth) return;
    list.scrollTo({
      left: left - (list.clientWidth - width) / 2,
      behavior: preferredScrollBehavior(),
    });
  }, [selectedId, order]);

  const linkedItemListed =
    linkedPane === undefined || work.some((item) => createInboxWorkPane(item).id === linkedPane.id);

  // Whatever is linked stays listed until it's deleted, archived, or replaced, perhaps by another
  // client. Remove browser-local composition then.
  useEffect(() => {
    if (linkedItemListed) return;
    panePublications.actions.clearLinkedPanes(INBOX_PANE.id);
  }, [linkedItemListed, panePublications]);

  function handleSelect(item: InboxWork) {
    const pane = createInboxWorkPane(item);
    if (linkedPane?.id === pane.id) return panePublications.actions.clearLinkedPanes(INBOX_PANE.id);
    panePublications.actions.publishLinkedPanes(INBOX_PANE.id, [pane]);
    onFocusPane?.(pane.id);
  }

  function createLaunchInput(message: ComposerMessage) {
    return {
      message: { ...message, model: defaultModel ?? undefined },
      location: { directory, useWorktree },
    };
  }

  return (
    <ScrollableFade axis="vertical" rootClassName="h-full">
      <div className="flex justify-center px-4 pt-[max(2rem,50vh-14rem)] pb-6 md:px-8 md:pb-8">
        <div className="w-full max-w-2xl">
          <ToyBots
            inks={DISPATCH_INKS}
            reaction="part"
            rocketColor="var(--agent-accent)"
            className="mx-auto h-32 w-80"
          />
          <section aria-labelledby="workspace-inbox-heading" className="space-y-2">
            <header className="flex items-center gap-2 px-1">
              <h2
                id="workspace-inbox-heading"
                className="flex min-w-32 flex-1 items-center gap-2 text-sm font-medium"
              >
                <InboxIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
                Inbox
                {selected && (
                  <span className="truncate font-normal text-muted-foreground">
                    · {selected.channel.name}
                  </span>
                )}
              </h2>
              <MotionScrollableFade
                ref={strip}
                layoutScroll
                role="group"
                aria-label="Inbox"
                aria-hidden={tabs.length === 0}
                className="relative flex min-h-9 w-fit gap-1 p-0.5"
              >
                <AnimatePresence initial={false} mode="popLayout" anchorX="right">
                  {tabs.map((tab) => (
                    <InboxTab
                      key={tab?.channel.id ?? WORK_TAB}
                      order={order}
                      label={tab?.channel.name ?? "Tasks"}
                      status={tab?.status}
                      active={tab === selected}
                      onSelect={() => setPicked(tab?.channel.id ?? WORK_TAB)}
                    >
                      {tab ? (
                        <ChannelAvatar avatar={tab.channel.avatar} className="size-6" />
                      ) : (
                        <ListTodo className="size-4" />
                      )}
                    </InboxTab>
                  ))}
                </AnimatePresence>
              </MotionScrollableFade>
            </header>
            {/* Working in a tab holds it. The composer stays mounted, so a draft's files survive
                other tabs. */}
            <div
              className="space-y-2"
              onPointerDown={() => setPicked(selectedId)}
              onFocus={() => setPicked(selectedId)}
            >
              {hasModels && (
                <div hidden={selected !== undefined} className="pb-2">
                  <SessionComposer
                    onSubmit={(message) => startSession(createLaunchInput(message))}
                    onRun={(message) => dispatchTask(createLaunchInput(message))}
                    models={models}
                    model={defaultModel}
                    onModelChange={setDefaultModel}
                    locationPicker={{
                      ...directorySelection,
                      useWorktree,
                      onUseWorktreeChange: setUseWorktree,
                    }}
                    directory={directory}
                  />
                </div>
              )}
              <AnimatePresence initial={false}>
                <InboxItem key={selectedId}>
                  {selected ? (
                    <div className="rounded-xl border bg-card p-3 pt-2">
                      <ChannelInbox
                        channel={selected.channel}
                        onDone={() =>
                          setPicked((current) => (current === selectedId ? undefined : current))
                        }
                      />
                    </div>
                  ) : work.length > 0 ? (
                    <InboxEntries work={work} linked={linkedPane?.id} onSelect={handleSelect} />
                  ) : (
                    <p className="px-1 py-2 text-sm italic text-muted-foreground">
                      Task results and automation runs will appear here.
                    </p>
                  )}
                </InboxItem>
              </AnimatePresence>
            </div>
          </section>
        </div>
      </div>
    </ScrollableFade>
  );
}

/** A tab named by its tooltip, with a dot while it waits for you or is unread. */
function InboxTab({
  ref,
  order,
  label,
  status,
  active,
  onSelect,
  children,
}: {
  ref?: Ref<HTMLButtonElement>;
  order: string;
  label: string;
  status?: "waiting" | "unread";
  active: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  const reduced = useReducedMotionConfig();
  const present = useIsPresent();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <m.button
            ref={ref}
            type="button"
            disabled={!present}
            aria-pressed={active}
            onClick={onSelect}
            layout={reduced ? false : "position"}
            layoutDependency={order}
            initial={{ opacity: 0, scale: 0.75 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.75 }}
            transition={{ duration: reduced ? 0 : 0.2, ease: "easeOut" }}
            aria-label={
              status ? `${label}, ${status === "waiting" ? "needs you" : "unread"}` : label
            }
            className="relative flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:bg-muted aria-pressed:text-foreground"
          />
        }
      >
        {children}
        <span
          className={cn(
            "absolute right-0.5 top-0.5 size-2.5 rounded-full ring-2 ring-background transition duration-200 ease-out motion-reduce:transition-none",
            status ? (status === "waiting" ? "bg-waiting" : "bg-unread") : "scale-0 opacity-0",
          )}
        />
      </TooltipTrigger>
      <TooltipContent sideOffset={6}>{label}</TooltipContent>
    </Tooltip>
  );
}
