import { MessageSquare } from "lucide-react";
import { Markdown } from "@/shared/ui/markdown";
import { RelativeTime } from "@/shared/ui/relative-time";
import type { SystemMessage as SystemMessageValue } from "../../../model";

/** A message another feature sent: its label and an optional body. */
export function SystemMessage({ message }: { message: SystemMessageValue }) {
  const { label, body } = message.content;

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="max-w-full rounded-lg border bg-secondary-background px-3 py-2.5 @md:max-w-[80%]">
        <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
          <MessageSquare className="size-4 shrink-0" />
          <span>{label}</span>
        </div>
        {body && (
          <Markdown preserveLineBreaks className="mt-2 min-w-0 break-words text-sm">
            {body}
          </Markdown>
        )}
      </div>
      {message.timestamp && (
        <RelativeTime className="text-xs text-muted-foreground" date={message.timestamp} />
      )}
    </div>
  );
}
