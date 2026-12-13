import { useEffect, useState } from "react";
import { createAtom, useSelector } from "@tanstack/react-store";
import { useWorkspaceSurface } from "@workspace/hooks/layout/surface";
import { createChannelPane } from "./model";

// A jump waits in this tab only until its Channel's pane takes it. Each one is a new value, so
// asking for the same message twice shows it twice.
const messagesToShow = createAtom<Readonly<Record<string, { sequence: number }>>>({});

/** Shows a Channel's message, focusing its pane where it's open and opening it otherwise. */
export function useShowChannelMessage() {
  const { reveal } = useWorkspaceSurface();
  return (channelId: string, sequence: number) => {
    messagesToShow.set((current) => ({ ...current, [channelId]: { sequence } }));
    reveal(createChannelPane(channelId));
  };
}

/** The message this visit to a Channel's pane was last asked to show. The visit takes it even
 *  while its transcript loads, so leaving first drops it. */
export function useMessageToShow(channelId: string) {
  const asked = useSelector(messagesToShow, (current) => current[channelId]);
  const [taken, setTaken] = useState(asked);
  if (asked && asked !== taken) setTaken(asked);
  useEffect(() => {
    if (!asked) return;
    messagesToShow.set((current) => {
      if (current[channelId] !== asked) return current;
      const rest = { ...current };
      delete rest[channelId];
      return rest;
    });
  }, [channelId, asked]);
  return taken;
}
