import type { EditorProps } from "@files/components/editor/kinds";
import { createEditorPane } from "@files/model/panes";
import { useMountedContent } from "@files/useFile";
import type { AppDefinition } from "@apps/model";
import { appQueries } from "@apps/queries";
import { AppHost, AppMount, type AppBundle } from "../host/AppHost";

/** Renders a file through the installed definition that opens its extension. */
export function AppEditor({
  definition,
  title,
  mode,
  file,
}: EditorProps & { definition: AppDefinition }) {
  return (
    <AppMount
      title={title}
      bundle={appQueries.bundle(definition.id, definition.revision)}
      resetKey={file.revision}
    >
      {(bundle) => <OpenedFileApp bundle={bundle} file={file} mode={mode} />}
    </AppMount>
  );
}

/** Mounts the app from the pane's latest text, including when it recovers from a crash. */
function OpenedFileApp({
  bundle,
  file,
  mode,
}: Pick<EditorProps, "file" | "mode"> & { bundle: AppBundle }) {
  const { source, latest: _latest, ...state } = file;
  const content = useMountedContent(file);
  return (
    <AppHost
      bundle={bundle}
      publisherPaneId={createEditorPane(source).id}
      openedFile={{ ...state, content, file: source, mode }}
    />
  );
}
