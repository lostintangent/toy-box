import { use, useEffectEvent, useLayoutEffect, useRef } from "react";
import { TerminalSession, TerminalTheme, TerminalView } from "thrush";
import { useWorkspaceSelector } from "@workspace/hooks/state";
import { getOrCreateClientId } from "@workspace/model/config/clientId";
import { usePreferredColorScheme } from "@/shared/hooks/usePreferredColorScheme";
import { TerminalContext } from "./TerminalShell";

/**
 * The pane that shows this tab's shell. Each mount opens a session on the tab's ID, which resumes the
 * shell the server kept, and unmounting lets go of it.
 */
export function Terminal() {
  const { viewRef, onClose } = use(TerminalContext);
  const containerRef = useRef<HTMLDivElement>(null);
  const handleClose = useEffectEvent(() => onClose?.());

  useLayoutEffect(() => {
    const view = new TerminalView({
      element: containerRef.current!,
      session: new TerminalSession({
        url: "/socket?service=terminal",
        id: getOrCreateClientId(),
        onStatus: (status) => status === "closed" && handleClose(),
      }),
      autoFocus: true,
      showsKeyRow: false,
    });
    viewRef.current = view;

    return () => {
      viewRef.current = null;
      view.dispose();
    };
  }, [viewRef]);

  // Configure the terminal theme to use the panel's background color
  // and make the cursor match the current accent color.
  const colorScheme = usePreferredColorScheme();
  const accent = useWorkspaceSelector((workspace) => workspace.settings.accentColor);

  useLayoutEffect(() => {
    viewRef.current!.theme = {
      ...TerminalTheme[colorScheme],
      background: getComputedStyle(containerRef.current!).backgroundColor,
      cursor: accent,
    };
  }, [viewRef, colorScheme, accent]);

  return <div ref={containerRef} className="h-full min-h-0 bg-panel" />;
}
