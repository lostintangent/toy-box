import { useId } from "react";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { FileText, Inbox as InboxIcon, Info, Trash2, TriangleAlert } from "lucide-react";
import { SessionPreview } from "@sessions/components/SessionPreview";
import { Button } from "@/shared/ui/button";
import { Markdown } from "@/shared/ui/markdown";
import { Skeleton } from "@/shared/ui/skeleton";
import { DestructiveConfirmationDialog } from "@/shared/dialogs/DestructiveConfirmationDialog";
import { openDialog } from "@/shared/dialogs/DialogHost";
import { SidebarStatusMark } from "@/shared/sidebar/SidebarStatus";
import { cn } from "@/shared/utils";
import { sessionAttention } from "@sessions/model/activity";
import { sessionMutations } from "@sessions/mutations";
import { sessionQueries } from "@sessions/queries";
import { useSessionActivity, useSessionsActivity } from "@sessions/useSessionActivity";
import type { Worker } from "@workers/model";
import { workerQueries } from "@workers/queries";
import type { InboxEntry } from "../model";
import { inboxMutations } from "../mutations";
import { isInboxTaskRunning, sortInboxEntries } from "../queries";

export function InboxEntries({
  entries,
  linkedEntryId,
  onSelect,
}: {
  entries: InboxEntry[];
  linkedEntryId?: string;
  onSelect: (entry: InboxEntry) => void;
}) {
  const { data: admittedIds } = useSuspenseQuery({
    ...workerQueries.active,
    select: selectInboxWorkerIds,
  });
  const admitted = new Set(admittedIds);
  const sortedEntries = useSessionsActivity((activities) =>
    sortInboxEntries(entries, activities, admitted),
  );

  return (
    <section aria-labelledby="workspace-inbox-heading" className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h2 id="workspace-inbox-heading" className="flex items-center gap-2 text-sm font-medium">
          <InboxIcon className="h-4 w-4 text-muted-foreground" />
          Inbox
        </h2>
      </div>
      {entries.length === 0 ? (
        <p className="px-1 py-2 text-sm italic text-muted-foreground">
          When you run tasks above, their results will appear here.
        </p>
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card">
          {sortedEntries.map((entry) => (
            <InboxEntryRow
              key={entry.id}
              entry={entry}
              admitted={admitted.has(entry.id)}
              linked={linkedEntryId === entry.id}
              onSelect={() => onSelect(entry)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function selectInboxWorkerIds(workers: Worker[]): string[] {
  return workers.flatMap((worker) => (worker.type === "inbox" ? [worker.sessionId] : []));
}

function InboxEntryRow({
  entry,
  admitted,
  linked,
  onSelect,
}: {
  entry: InboxEntry;
  admitted: boolean;
  linked: boolean;
  onSelect: () => void;
}) {
  const { mutate: deleteEntry } = useMutation(inboxMutations.deleteEntry(entry.id));
  const { data: session } = useQuery({
    ...sessionQueries.catalog,
    // A result has its own label and no preview, so it never reads its session.
    select: (catalog) =>
      entry.kind === "result" ? undefined : catalog.sessions.find(({ id }) => id === entry.id),
  });
  const { unread, waiting, status } = useSessionActivity(entry.id);
  const running = isInboxTaskRunning(status, admitted);
  const mark = running && !waiting ? "running" : sessionAttention(status, false);
  const { mutate: markRead } = useMutation(sessionMutations.markRead(entry.id));
  const pending = entry.kind === "pending";
  const label =
    entry.kind === "result"
      ? entry.message
      : session?.title || (entry.kind === "error" ? entry.error : undefined);
  const labelId = useId();

  function handleSelect() {
    if (unread) markRead();
    onSelect();
  }

  return (
    <div
      className={cn(
        "group/inbox flex items-center border-b text-sm transition-colors last:border-b-0 hover:bg-muted/50",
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
        status={mark}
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

const STATUS_LABELS = {
  running: "is running",
  waiting: "is waiting for input",
  unread: "has unread activity",
};

function InboxEntryAction({
  label,
  status,
  onDelete,
}: {
  label?: string;
  status?: keyof typeof STATUS_LABELS;
  onDelete: () => void;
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
    </div>
  );
}
