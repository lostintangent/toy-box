import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getRecentDirectories } from "../../model/recentDirectories";
import { sessionQueries } from "../../queries";

/** A new session's directory picker state. An untouched selection follows the latest recent
 *  directory and null keeps an explicit clear, so `directory` is where the session would start. */
export function useDirectorySelection(enabled = true) {
  const [value, onValueChange] = useState<string | null>();
  const followsRecent = enabled && value === undefined;
  const { data: recentDirectory } = useQuery({
    ...sessionQueries.catalog,
    enabled: followsRecent,
    select: (state) => (followsRecent ? getRecentDirectories(state.sessions)[0]?.cwd : undefined),
  });
  const directory = value === undefined ? recentDirectory : (value ?? undefined);
  return { value, onValueChange, directory };
}
