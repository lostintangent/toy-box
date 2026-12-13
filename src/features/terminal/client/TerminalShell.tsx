import { Fragment, lazy, Suspense, useRef } from "react";
import { ClientOnly } from "@tanstack/react-router";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, X, type LucideIcon } from "lucide-react";
import type { TerminalView } from "thrush";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/utils";
import { useWorkspaceSelector } from "@workspace/hooks/state";

// Thrush loads with the pane, so opening Toy Box doesn't load the terminal bundle.
const Terminal = lazy(() => import("./Terminal").then(({ Terminal }) => ({ default: Terminal })));

type QuickKey = { label: string; key: { key: string; ctrlKey?: boolean }; icon?: LucideIcon };

/** Keys a phone keyboard lacks, in visual groups. A key without an icon shows its label. */
const QUICK_KEYS: QuickKey[][] = [
  [
    { label: "Left arrow", key: { key: "ArrowLeft" }, icon: ArrowLeft },
    { label: "Up arrow", key: { key: "ArrowUp" }, icon: ArrowUp },
    { label: "Down arrow", key: { key: "ArrowDown" }, icon: ArrowDown },
    { label: "Right arrow", key: { key: "ArrowRight" }, icon: ArrowRight },
  ],
  [
    { label: "Tab", key: { key: "Tab" } },
    { label: "Esc", key: { key: "Escape" } },
  ],
  [{ label: "Ctrl+C", key: { key: "c", ctrlKey: true } }],
];

const skeleton = (
  <div className="relative flex-1 min-h-0 p-2 pb-0">
    <div className="h-5 w-72 max-w-full rounded-md bg-foreground/5 animate-pulse" />
  </div>
);

/** The terminal pane with its Close button and the phone's quick keys. */
export function TerminalShell({ onClose }: { onClose?: () => void }) {
  const viewRef = useRef<TerminalView>(null);
  const primaryEntity = useWorkspaceSelector((workspace) => workspace.settings.primaryEntity);

  // Ending a shown shell closes the pane when Thrush reports it, so only a pane without one closes here.
  function handleClose() {
    if (viewRef.current) viewRef.current.client.close();
    else onClose?.();
  }

  return (
    <div className="relative flex h-full flex-col bg-background group">
      {/* Mobile back button bar */}
      <div className="p-2 pt-0 border-b bg-background md:hidden shrink-0 flex items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={handleClose} className="gap-2">
          <ArrowLeft className="h-4 w-4" />
          <span>
            Back to <span className="capitalize">{primaryEntity}</span>
          </span>
        </Button>
        <div className="flex items-center gap-1.5">
          {QUICK_KEYS.map((group) => (
            <div
              key={group[0]!.label}
              className="flex items-center rounded-md border border-border bg-muted/40 shadow-xs overflow-hidden"
            >
              {group.map(({ label, key, icon: Icon }, index) => (
                <Fragment key={label}>
                  {index > 0 && <div className="h-4 w-px bg-border/70" />}
                  <Button
                    type="button"
                    variant="ghost"
                    size={Icon ? "icon-xs" : "xs"}
                    className={cn(
                      "h-6 rounded-none hover:bg-muted/60",
                      Icon ? "w-6" : "px-2 text-2xs font-semibold tracking-wide",
                    )}
                    // Focus stays in the terminal, so a key neither raises nor drops the keyboard.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => viewRef.current?.sendKey(key)}
                    aria-label={label}
                    title={label}
                  >
                    {Icon ? <Icon className="h-3 w-3" /> : label}
                  </Button>
                </Fragment>
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* Desktop close button (matches WorkspaceGrid styling) */}
      <button
        onClick={handleClose}
        className="absolute top-3 right-3 z-20 hidden md:block bg-background/90 backdrop-blur-sm hover:bg-background border border-border rounded-md p-1.5 shadow-sm hover:shadow-md opacity-0 group-hover:opacity-100 transition-opacity duration-200"
        aria-label="Close terminal"
      >
        <X className="h-4 w-4 text-muted-foreground hover:text-foreground" />
      </button>

      <div className="flex-1 min-h-0 bg-panel">
        <ClientOnly fallback={skeleton}>
          <Suspense fallback={skeleton}>
            <Terminal viewRef={viewRef} onClose={onClose} />
          </Suspense>
        </ClientOnly>
      </div>
    </div>
  );
}
