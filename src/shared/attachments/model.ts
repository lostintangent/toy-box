import { z } from "zod";

const attachmentSchema = z.object({
  mimeType: z.string().startsWith("image/"),
  base64: z.string(),
});

export type Attachment = z.infer<typeof attachmentSchema>;
export type AttachmentReference = {
  name: string;
  url: string;
  mimeType: string;
  /** An image's size as displayed, when its server could read it. */
  width?: number;
  height?: number;
};

export const attachmentsSchema = z.array(attachmentSchema);

/** Whether a type is in an `accept` list of types and `type/*` wildcards, read as a file input does. */
export function acceptsType(accept: string, mimeType: string): boolean {
  return accept.split(",").some((type) => mimeType.startsWith(type.trim().replace("*", "")));
}
