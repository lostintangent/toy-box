import { lazy, Suspense, type ReactNode } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { CatchBoundary } from "@tanstack/react-router";
import { createAtom, useSelector } from "@tanstack/react-store";
import { sessionQueries } from "@sessions/queries";
import { Skeleton } from "@/shared/ui/skeleton";
import type { WorkspacePane } from "@workspace/model/panes";
import { workspaceFileId, type WorkspaceFileMode } from "../../model";
import { resolveEditorPaneMode } from "../../model/panes";
import { createFileServeBaseUrl } from "../../model/paths";
import { PaneActions, PaneStatus, type PaneVariant } from "@/shared/panes/PaneSlots";
import { WorkersMenu } from "@workers/components/WorkersMenu";
import { useFile, useMountedContent } from "../../useFile";
import { useEditorKind, type EditorProps, type EditorKind } from "./kinds";
import { EditorActions } from "./actions";

const AppEditor = lazy(() =>
  import("@apps/components/panes/AppEditor").then((module) => ({ default: module.AppEditor })),
);

type EditorPaneProps = {
  pane: WorkspacePane<"editor">;
  variant?: PaneVariant;
};

/** The mode the user picked for each file in this tab, by file id, wherever the file is shown. */
const chosenModes = createAtom<Readonly<Record<string, WorkspaceFileMode>>>({});

/** Composes one workspace file's lifecycle — content, workers, actions, and renderer. */
export function EditorPane({ pane, variant = "normal" }: EditorPaneProps) {
  const { file, title } = pane;
  const fileId = workspaceFileId(file);
  const { data: ownedByAutomation } = useSuspenseQuery({
    ...sessionQueries.catalog,
    select: ({ ownership }) =>
      pane.sessionId !== undefined && ownership[pane.sessionId]?.type === "automation",
  });
  const chosenMode = useSelector(chosenModes, (modes) => modes[fileId]);
  const mode = resolveEditorPaneMode(pane, ownedByAutomation, chosenMode);
  const kind = useEditorKind(file);
  const { binary = false, editable = !binary } = kind;
  const fileState = useFile(file, mode);
  const baseUri =
    typeof window === "undefined"
      ? undefined
      : `${window.location.origin}${createFileServeBaseUrl(file)}`;
  const { error, isLoading, isSaving, isReady, revision, workers } = fileState;
  const renders = isReady || (binary && revision > 0);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      {file.kind === "session" && workers.length > 0 && (
        <PaneStatus>
          <WorkersMenu workers={workers} variant={variant} />
        </PaneStatus>
      )}
      {((editable && renders) || isSaving) && (
        <PaneActions>
          <EditorActions
            editable={editable && renders}
            mode={mode}
            isSaving={isSaving}
            onModeChange={(nextMode) =>
              chosenModes.set((modes) => ({ ...modes, [fileId]: nextMode }))
            }
            variant={variant}
          />
        </PaneActions>
      )}
      {isReady && error && <EditorBanner>{error}</EditorBanner>}
      <div className="min-h-0 flex-1">
        {isLoading ? (
          <EditorSkeleton />
        ) : renders ? (
          <EditorContent
            key={kind.id}
            kind={kind}
            title={title}
            mode={mode}
            variant={variant}
            baseUri={baseUri}
            file={fileState}
          />
        ) : (
          <EditorMessage>{error ?? "Unable to load this file."}</EditorMessage>
        )}
      </div>
    </div>
  );
}

/** Mounts one kind's renderer, starting it from the pane's latest text. */
function EditorContent({ kind, file, ...props }: EditorProps & { kind: EditorKind }) {
  const content = useMountedContent(file);
  const editor = { ...props, file: { ...file, content } };
  return (
    <CatchBoundary getResetKey={() => kind.id} errorComponent={EditorFailure}>
      <Suspense fallback={<EditorSkeleton />}>
        {"definition" in kind ? (
          <AppEditor {...editor} definition={kind.definition} />
        ) : (
          <kind.Renderer {...editor} />
        )}
      </Suspense>
    </CatchBoundary>
  );
}

function EditorFailure() {
  return <EditorMessage>Unable to load this view.</EditorMessage>;
}

function EditorBanner({ children }: { children: ReactNode }) {
  return (
    <div className="shrink-0 border-b bg-background px-3 py-2 text-xs text-muted-foreground">
      {children}
    </div>
  );
}

function EditorSkeleton() {
  return (
    <div className="space-y-3 p-6">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  );
}

function EditorMessage({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}
