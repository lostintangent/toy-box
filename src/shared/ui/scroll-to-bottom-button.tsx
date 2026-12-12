import { ArrowDown } from "lucide-react";
import { Button } from "@/shared/ui/button";

export function ScrollToBottomButton({
  isAtBottom,
  onScrollToBottom,
}: {
  isAtBottom: boolean;
  onScrollToBottom: () => void;
}) {
  if (isAtBottom) return null;

  return (
    <Button
      variant="secondary"
      className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border bg-background shadow-lg motion-safe:animate-in motion-safe:fade-in-0"
      onClick={onScrollToBottom}
    >
      <ArrowDown className="h-4 w-4" />
      Scroll down
    </Button>
  );
}
