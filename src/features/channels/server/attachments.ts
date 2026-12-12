import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import type { Attachment, AttachmentReference } from "@/shared/attachments/model";
import type { ChannelAvatar } from "@channels/model";
import { machineFile } from "@files/model";
import { createFileServeUrl } from "@files/model/paths";
import { imageSize } from "./imageSize";

/** A file is served by its extension, which is its type's subtype except for these. */
const UPLOAD_EXTENSIONS: Record<string, string> = {
  "video/quicktime": "mov",
  "video/x-m4v": "m4v",
};

/** What a message records of an attachment: its name, which its folder in the Channel locates, and
 *  an image's size, read once as it's stored. */
export type StoredAttachment = Omit<AttachmentReference, "url" | "mimeType">;

/** Keeps a message's uploads and files in its Channel, so they outlive the files they came from.
 *  A retried post rewrites the same files. Returns what its message records. */
export async function storeChannelAttachments(
  channelId: string,
  messageId: string,
  attachments: readonly (Attachment | string)[],
): Promise<StoredAttachment[]> {
  const names = uniqueAttachmentNames(
    attachments.map((attachment) => {
      if (typeof attachment === "string") return basename(attachment);
      const [kind, subtype] = attachment.mimeType.split(/[/+]/);
      return `${kind}.${UPLOAD_EXTENSIONS[attachment.mimeType] ?? subtype}`;
    }),
  );
  return Promise.all(
    attachments.map(async (attachment, index) => {
      const name = names[index]!;
      const path = channelAttachmentPath(channelId, messageId, name);
      await Bun.write(
        path,
        typeof attachment === "string"
          ? Bun.file(attachment)
          : Buffer.from(attachment.base64, "base64"),
      );
      // A JPEG's frame header follows its EXIF, which phone photos keep well within this.
      return {
        name,
        ...imageSize(
          await Bun.file(path)
            .slice(0, 128 * 1024)
            .bytes(),
        ),
      };
    }),
  );
}

/** A message records each attachment's name; its folder in the Channel fixes the rest. */
export function channelAttachmentPath(channelId: string, messageId: string, name: string) {
  return join(channelDirectory(channelId), "attachments", messageId, name);
}

export function channelAttachment(
  channelId: string,
  messageId: string,
  { name, ...size }: StoredAttachment,
): AttachmentReference {
  const path = channelAttachmentPath(channelId, messageId, name);
  return {
    name,
    url: createFileServeUrl(machineFile(path)),
    mimeType: Bun.file(path).type,
    ...size,
  };
}

/** Keeps each name as sent, except that a repeat gains `-2`, `-3` before its extension. Names
 *  compare without case, as they do on the default macOS file system. */
export function uniqueAttachmentNames(names: readonly string[]): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    const extension = extname(name);
    const stem = name.slice(0, name.length - extension.length);
    let unique = name;
    for (let suffix = 2; taken.has(unique.toLowerCase()); suffix++) {
      unique = `${stem}-${suffix}${extension}`;
    }
    taken.add(unique.toLowerCase());
    return unique;
  });
}

const AVATAR_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const AVATAR_MAX_BYTES = 256 * 1024;

/** Keeps the lead's chosen image in its Channel under a name its content fixes, so a new image gets
 *  a new URL. Earlier images stay until the Channel is deleted, so each avatar change's message
 *  keeps showing its own. Returns the name. */
export async function storeChannelAvatar(channelId: string, path: string): Promise<string> {
  const extension = extname(path).toLowerCase();
  if (!AVATAR_EXTENSIONS.has(extension)) throw new Error("Use a PNG, JPEG, or WebP image.");
  const source = Bun.file(path);
  if (source.size > AVATAR_MAX_BYTES) throw new Error("Use an image of at most 256 KB.");
  const bytes = await source.bytes();
  const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 16);
  const name = `avatar-${hash}${extension}`;
  await Bun.write(join(channelDirectory(channelId), name), bytes);
  return name;
}

/** A Channel's avatar as clients draw it: a mark as chosen, or its stored image's URL. */
export function channelAvatar(channelId: string, avatar: ChannelAvatar): ChannelAvatar {
  return "image" in avatar
    ? { image: createFileServeUrl(machineFile(join(channelDirectory(channelId), avatar.image))) }
    : avatar;
}

export async function deleteChannelFiles(channelId: string) {
  await rm(channelDirectory(channelId), { recursive: true, force: true });
}

function channelDirectory(channelId: string) {
  return join(homedir(), ".toy-box", "channels", channelId);
}
