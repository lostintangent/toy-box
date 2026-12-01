import { useEffect, useRef, useState } from "react";
import { acceptsType, type Attachment } from "@/shared/attachments/model";

/** Owns the files being assembled for one composer draft. It takes the types `accept` lists, as
 *  a file input does, and refuses any file over `maxBytes` aloud. */
export function useAttachments({ accept = "image/*", maxBytes = Infinity } = {}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const [items, setItems] = useState<Attachment[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [refusals, setRefusals] = useState<string[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  function append(attachments: readonly Attachment[]) {
    if (attachments.length > 0) setItems((current) => [...current, ...attachments]);
  }

  function attachFiles(files: Iterable<File>) {
    const accepted = [...files].filter((file) => acceptsType(accept, file.type));
    if (accepted.length === 0) return false;

    const fitting = accepted.filter((file) => file.size <= maxBytes);
    setRefusals(
      accepted
        .filter((file) => file.size > maxBytes)
        .map((file) => `${file.name} is over ${maxBytes / 1_000_000} MB`),
    );
    const currentGeneration = generation.current;
    setPendingCount((count) => count + fitting.length);
    void Promise.all(fitting.map(readAttachment)).then((results) => {
      if (generation.current !== currentGeneration) return;
      setPendingCount((count) => count - fitting.length);
      append(results.filter((attachment) => attachment !== undefined));
    });
    return true;
  }

  function handlePaste(event: React.ClipboardEvent<HTMLElement>) {
    if (attachFiles(event.clipboardData.files)) event.preventDefault();
  }

  function clear() {
    generation.current += 1;
    setItems([]);
    setPendingCount(0);
    setRefusals([]);
    setIsDragging(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  return {
    items,
    pendingCount,
    refusals,
    isDragging,
    append,
    remove: (index: number) =>
      setItems((current) => current.filter((_, position) => position !== index)),
    removeLast: () => setItems((current) => current.slice(0, -1)),
    dismissRefusal: (index: number) =>
      setRefusals((current) => current.filter((_, position) => position !== index)),
    clear,
    handlePaste,
    fileInputProps: {
      ref: fileInputRef,
      type: "file" as const,
      accept,
      multiple: true,
      className: "hidden",
      onChange(event: React.ChangeEvent<HTMLInputElement>) {
        attachFiles(event.target.files ?? []);
        event.target.value = "";
      },
    },
    openPicker: () => fileInputRef.current?.click(),
    dropTargetProps: {
      onDragEnter(event: React.DragEvent) {
        event.preventDefault();
        setIsDragging(true);
      },
      onDragLeave(event: React.DragEvent) {
        event.preventDefault();
        const relatedTarget = event.relatedTarget as Node | null;
        if (!relatedTarget || !event.currentTarget.contains(relatedTarget)) setIsDragging(false);
      },
      onDragOver(event: React.DragEvent) {
        event.preventDefault();
      },
      onDrop(event: React.DragEvent) {
        event.preventDefault();
        setIsDragging(false);
        attachFiles(event.dataTransfer.files);
      },
    },
  };
}

function readAttachment(file: File): Promise<Attachment | undefined> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = typeof reader.result === "string" ? reader.result.split(",")[1] : undefined;
      resolve(base64 ? { base64, mimeType: file.type } : undefined);
    };
    reader.onerror = () => resolve(undefined);
    reader.onabort = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
}
