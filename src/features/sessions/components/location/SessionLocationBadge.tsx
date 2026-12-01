import { Badge } from "@/shared/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { SessionLocationIcon } from "./SessionLocationIcon";
import { resolveSessionLocation } from "./locationDisplay";
import { useSessionContext } from "./useSessionContext";

/** Where a session works, as its repository or else its directory, with the full path on hover. */
export function SessionLocationBadge({
  cwd,
  repository,
  gitRoot,
  isWorktree = false,
}: {
  cwd?: string;
  repository?: string;
  gitRoot?: string;
  isWorktree?: boolean;
}) {
  const { context, error } = useSessionContext({ directory: cwd, repository, gitRoot });
  const location = resolveSessionLocation({
    repository: context.repository,
    gitRoot: context.gitRoot,
    cwd: context.directory,
  });
  if (!location) return null;

  return (
    <div className="flex min-w-0 items-center">
      <Tooltip>
        <TooltipTrigger
          render={
            <Badge
              variant="metadata"
              className="max-w-44"
              aria-label={location.description}
              aria-description={error?.message}
            >
              <SessionLocationIcon
                kind={location.kind}
                isWorktree={isWorktree}
                className="h-3 w-3 shrink-0"
              />
              <span className="truncate">{location.label}</span>
            </Badge>
          }
        />
        <TooltipContent sideOffset={6} className="max-w-96 break-all">
          {location.tooltip}
          {error && <p>Repository information unavailable: {error.message}</p>}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}
