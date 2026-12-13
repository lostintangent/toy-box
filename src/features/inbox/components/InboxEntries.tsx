import { useId } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Clock3, FileText, Info, Trash2, TriangleAlert } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { SessionPreview } from "@sessions/components/SessionPreview";
import { InboxItem } from "@/shared/messages/InboxItem";
import { Button } from "@/shared/ui/button";
import { Markdown } from "@/shared/ui/markdown";
import { Skeleton } from "@/shared/ui/skeleton";
import { DestructiveConfirmationDialog } from "@/shared/dialogs/DestructiveConfirmationDialog";
import { openDialog } from "@/shared/dialogs/DialogHost";
import { SidebarStatusMark } from "@/shared/sidebar/SidebarStatus";
import { cn } from "@/shared/utils";
import { sessionMutations } from "@sessions/mutations";
import { sessionQueries } from "@sessions/queries";
import { inboxMutations } from "../mutations";
import { createInboxWorkPane, type InboxWork } from "../queries";

/** Tasks and automation runs, each a row that links its result. */
export function InboxEntries({
  work,
  linked,
  onSelect,
}: {
  work: InboxWork[];
  /** The id of the pane the Inbox links. */
  linked?: string;
  onSelect: (item: InboxWork) => void;
}) {
  return (
    <div className="divide-y overflow-hidden rounded-lg border bg-card">
      <AnimatePresence initial={false}>
        {work.map((item) => {
          const row = {
            linked: linked === createInboxWorkPane(item).id,
            onSelect: () => onSelect(item),
          };
          return (
            <InboxItem key={item.id}>
              {"entry" in item ? (
                <InboxEntryRow task={item} {...row} />
              ) : (
                <InboxRunRow run={item} {...row} />
              )}
            </InboxItem>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

type RowProps = { linked: boolean; onSelect: () => void };

function InboxEntryRow({
  task: { entry, status },
  linked,
  onSelect,
}: RowProps & { task: Extract<InboxWork, { entry: unknown }> }) {
  const { mutate: deleteEntry } = useMutation(inboxMutations.deleteEntry(entry.id));
  const { data: session } = useQuery({
    ...sessionQueries.catalog,
    // A result has its own label and no preview, so it never reads its session.
    select: (catalog) =>
      entry.kind === "result" ? undefined : catalog.sessions.find(({ id }) => id === entry.id),
  });
  const { mutate: markRead } = useMutation(sessionMutations.markRead(entry.id));
  const pending = entry.kind === "pending";
  const label =
    entry.kind === "result"
      ? entry.message
      : session?.title || (entry.kind === "error" ? entry.error : undefined);
  const labelId = useId();

  function handleSelect() {
    if (status === "unread") markRead();
    onSelect();
  }

  return (
    <div
      className={cn(
        "group/inbox flex items-center text-sm transition-colors hover:bg-muted/50",
        pending && "bg-muted/30",
        linked && "bg-muted/60",
      )}
    >
      {entry.kind === "error" ? (
        <button
          type="button"
          aria-pressed={linked}
          onClick={handleSelect}
          className="flex min-w-0 flex-1 items-start gap-3 px-4 py-3 text-left"
        >
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <span className="min-w-0 break-words text-destructive">{entry.error}</span>
        </button>
      ) : (
        <SessionPreview sessionId={entry.id} disabled={!pending || !session}>
          <div className="relative flex min-w-0 flex-1 items-start gap-3 px-4 py-3 text-left">
            <button
              type="button"
              aria-labelledby={label ? labelId : undefined}
              aria-label={label ? undefined : "Loading inbox entry"}
              aria-pressed={linked}
              onClick={handleSelect}
              className="absolute inset-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-ring"
            />
            {entry.kind === "result" && entry.artifact ? (
              <FileText
                className={cn(
                  "pointer-events-none mt-0.5 h-4 w-4 shrink-0 text-muted-foreground",
                  linked && "text-primary",
                )}
              />
            ) : (
              <Info className="pointer-events-none mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            {label ? (
              <div
                id={labelId}
                className={cn(
                  "pointer-events-none relative z-10 min-w-0 break-words [&_a]:pointer-events-auto",
                  pending && "italic text-muted-foreground",
                )}
              >
                <Markdown preserveLineBreaks linkSafety={{ enabled: false }}>
                  {label}
                </Markdown>
              </div>
            ) : (
              <Skeleton className="pointer-events-none mt-0.5 h-4 w-3/5 max-w-80" />
            )}
          </div>
        </SessionPreview>
      )}
      <InboxEntryAction
        label={label}
        status={status}
        onDelete={() => {
          // Errors confirm too, since an unreadable result may still have an artifact.
          if (entry.kind === "error" || (entry.kind === "result" && entry.artifact))
            openDialog((dialog) => (
              <DestructiveConfirmationDialog
                {...dialog}
                title="Delete inbox entry?"
                description="This will permanently delete this inbox entry and its attached artifact. This action cannot be undone."
                mutation={inboxMutations.deleteEntry(entry.id)}
              />
            ));
          else deleteEntry();
        }}
      />
    </div>
  );
}

/** An automation's latest run, listed while it needs you. Opening it reads it. */
function InboxRunRow({
  run: { automation, status },
  linked,
  onSelect,
}: RowProps & { run: Extract<InboxWork, { automation: unknown }> }) {
  return (
    <div
      className={cn(
        "flex items-center text-sm transition-colors hover:bg-muted/50",
        linked && "bg-muted/60",
      )}
    >
      <button
        type="button"
        aria-pressed={linked}
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left"
      >
        <Clock3
          className={cn("h-4 w-4 shrink-0 text-muted-foreground", linked && "text-primary")}
        />
        <span className="min-w-0 truncate">{automation.title}</span>
      </button>
      <InboxEntryAction label={automation.title} status={status} />
    </div>
  );
}

const STATUS_LABELS = {
  running: "is running",
  waiting: "is waiting for input",
  unread: "has unread activity",
};

/** A row's status mark. A deletable row's mark gives way to its delete button on hover. */
function InboxEntryAction({
  label,
  status,
  onDelete,
}: {
  label?: string;
  status?: keyof typeof STATUS_LABELS;
  onDelete?: () => void;
}) {
  return (
    <div className="relative mr-2 h-8 w-8 shrink-0">
      {status && (
        <div
          className="absolute inset-0 flex items-center justify-center transition-opacity group-hover/inbox:opacity-0 group-focus-within/inbox:opacity-0"
          aria-label={`${label || "Inbox entry"} ${STATUS_LABELS[status]}`}
        >
          <SidebarStatusMark kind={status} />
        </div>
      )}
      {onDelete && (
        <Button
          type="button"
          variant="destructive-ghost"
          size="icon"
          aria-label={label ? `Delete inbox entry: ${label}` : "Delete inbox entry"}
          className={cn(
            "absolute inset-0 h-8 w-8",
            status &&
              "pointer-events-none opacity-0 transition-opacity group-hover/inbox:pointer-events-auto group-hover/inbox:opacity-100 group-focus-within/inbox:pointer-events-auto group-focus-within/inbox:opacity-100",
          )}
          onClick={onDelete}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  );
}
