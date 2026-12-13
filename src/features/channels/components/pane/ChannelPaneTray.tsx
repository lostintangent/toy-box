import { channelArtifactsNewestFirst, channelTasksDiff, type ChannelState } from "@channels/model";
import { useRevealFile } from "@files/useRevealFile";
import { ComposerTray } from "@sessions/components/outputs/ComposerTray";
import { WorkspacePreview } from "@sessions/components/outputs/WorkspacePreview";
import { ChannelBookmarks } from "./ChannelBookmarks";
import { useChannelPane } from "./ChannelPaneContext";
import { useChannelTaskItems, TaskDiff } from "./channelTaskItems";

/** The pane composer's tray: the Channel's tasks, shared artifacts, bookmarks, and preview. */
export function ChannelPaneTray({
  state,
  onShowMessage,
  onLoadPrevious,
}: {
  state?: ChannelState;
  /** Shows a message in the transcript, loading older history through it first when needed. */
  onShowMessage: (sequence: number) => void;
  onLoadPrevious: (throughSequence: number) => void;
}) {
  const openArtifact = useRevealFile();
  const { agents, bookmarks } = useChannelPane();
  const channel = state?.channel;
  const diff = channelTasksDiff(channel?.tasks ?? []);
  const artifacts = channelArtifactsNewestFirst(state?.artifacts ?? []).map(
    ({ file, title, sharedAt }) => ({ file, label: title, time: Date.parse(sharedAt) }),
  );
  const checklist = useChannelTaskItems({
    tasks: channel?.tasks ?? [],
    owners: agents,
    artifacts: state?.artifacts ?? [],
    onArtifactOpen: ({ file }) => openArtifact(file),
    closeOnArtifactOpen: true,
  });

  return (
    <ComposerTray
      artifacts={artifacts}
      checklist={checklist}
      artifactTimeLabel="Shared"
      checklistLabel="Tasks"
      checklistHeaderDetail={diff && <TaskDiff diff={diff} />}
      leadingOutput={
        state &&
        bookmarks.length > 0 && (
          <ChannelBookmarks
            messages={state.messages}
            onShow={onShowMessage}
            onLoad={onLoadPrevious}
          />
        )
      }
      extraOutput={channel?.preview && <WorkspacePreview preview={channel.preview} />}
      onOpenArtifact={openArtifact}
    />
  );
}
