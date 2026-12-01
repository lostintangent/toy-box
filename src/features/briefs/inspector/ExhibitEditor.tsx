import { useState, type ReactNode } from "react";
import { Box, File, Folder, Plus, Trash2, type LucideIcon } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Textarea } from "@/shared/ui/textarea";
import { cn } from "@/shared/utils";
import type {
  BriefExhibit,
  DomainTreeEntry,
  ExhibitUpdate,
  FileTreeEntry,
  SourcePolicy,
  TreeChange,
  TreeEntry,
} from "../model/index";
import { TREE_CHANGE_LABEL } from "../sections/vocabulary";
import { ChangeField, EditorForm, LabeledEditorField, SourceField } from "./EditorForm";

const TREE_CHANGE_CHOICES: Record<TreeChange | "unchanged", string> = {
  unchanged: "No change",
  ...TREE_CHANGE_LABEL,
};

export function ExhibitEditor({
  sourcePolicy,
  allowExisting = true,
  exhibit,
  onSave,
  onCancel,
}: {
  sourcePolicy: SourcePolicy;
  allowExisting?: boolean;
  exhibit: BriefExhibit;
  onSave: (update: ExhibitUpdate) => string | undefined;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<ExhibitUpdate>(() => {
    const { id: _id, basedOn: _basedOn, ...update } = exhibit;
    return update;
  });

  return (
    <EditorForm
      current={exhibit}
      draft={draft}
      onSave={(next) => onSave(normalizeExhibit(next))}
      onCancel={onCancel}
    >
      <LabeledEditorField label="Title">
        {(id) => (
          <Input
            id={id}
            value={draft.title}
            onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))}
            autoFocus
            required
          />
        )}
      </LabeledEditorField>

      <ChangeField
        value={draft.change}
        allowExisting={allowExisting}
        onChange={(change) => setDraft((current) => ({ ...current, change }))}
      />

      <LabeledEditorField label="What this detail settles" hint="Optional">
        {(id) => (
          <Textarea
            id={id}
            value={draft.description ?? ""}
            onChange={(event) =>
              setDraft((current) => ({ ...current, description: event.target.value }))
            }
            placeholder="Why this definition belongs in the brief."
          />
        )}
      </LabeledEditorField>

      {draft.kind === "pseudocode" ? (
        <PseudocodeFields
          language={draft.language}
          content={draft.content}
          onLanguageChange={(language) =>
            setDraft((current) =>
              current.kind === "pseudocode" ? { ...current, language } : current,
            )
          }
          onContentChange={(content) =>
            setDraft((current) =>
              current.kind === "pseudocode" ? { ...current, content } : current,
            )
          }
        />
      ) : draft.kind === "tree" && draft.type === "files" ? (
        <TreeFields
          tree={FILE_TREE}
          roots={draft.roots}
          onChange={(roots) =>
            setDraft((current) =>
              current.kind === "tree" && current.type === "files" ? { ...current, roots } : current,
            )
          }
        />
      ) : draft.kind === "tree" ? (
        <TreeFields
          tree={DOMAIN_TREE}
          roots={draft.roots}
          onChange={(roots) =>
            setDraft((current) =>
              current.kind === "tree" && current.type === "domain"
                ? { ...current, roots }
                : current,
            )
          }
        />
      ) : draft.kind === "flow" ? (
        <p className="rounded-lg border border-border/70 bg-muted/20 p-2.5 text-[10.5px] leading-relaxed text-muted-foreground">
          Flow nodes, connections, paths, and regions are edited together by regenerating their
          owning definition. Direct edits preserve that authored structure.
        </p>
      ) : draft.kind === "prototype" && "content" in draft ? (
        <LabeledEditorField label="Prototype markup">
          {(id) => (
            <Textarea
              id={id}
              value={draft.content}
              onChange={(event) =>
                setDraft((current) =>
                  current.kind === "prototype" && "content" in current
                    ? { ...current, content: event.target.value }
                    : current,
                )
              }
              placeholder="<html>...</html> or <svg>...</svg>"
              className="min-h-56 font-mono text-xs"
              spellCheck={false}
              required
            />
          )}
        </LabeledEditorField>
      ) : (
        <LabeledEditorField label={draft.kind === "image" ? "Image URI" : "Prototype URI"}>
          {(id) => (
            <Input
              id={id}
              value={draft.uri}
              onChange={(event) =>
                setDraft((current) =>
                  current.kind === "image" || (current.kind === "prototype" && "uri" in current)
                    ? { ...current, uri: event.target.value }
                    : current,
                )
              }
              placeholder={
                draft.kind === "image"
                  ? "./diagram.svg or https://example.com/diagram.png"
                  : "./prototype.html or https://example.com/prototype"
              }
              required
            />
          )}
        </LabeledEditorField>
      )}

      {draft.kind === "image" && (
        <LabeledEditorField label="Alternative text">
          {(id) => (
            <Input
              id={id}
              value={draft.altText}
              onChange={(event) =>
                setDraft((current) =>
                  current.kind === "image" ? { ...current, altText: event.target.value } : current,
                )
              }
              placeholder="Describe the visual information this image conveys."
              required
            />
          )}
        </LabeledEditorField>
      )}

      <SourceField
        sourcePolicy={sourcePolicy}
        change={draft.change}
        value={draft.source}
        onChange={(source) => setDraft((current) => ({ ...current, source }))}
      />
    </EditorForm>
  );
}

function PseudocodeFields({
  language,
  content,
  onLanguageChange,
  onContentChange,
}: {
  language?: string;
  content: string;
  onLanguageChange: (language: string) => void;
  onContentChange: (content: string) => void;
}) {
  return (
    <>
      <LabeledEditorField label="Language" hint="Optional">
        {(id) => (
          <Input
            id={id}
            value={language ?? ""}
            onChange={(event) => onLanguageChange(event.target.value)}
            placeholder="typescript, sql, bash, json..."
          />
        )}
      </LabeledEditorField>
      <LabeledEditorField label="Pseudocode or interface">
        {(id) => (
          <Textarea
            id={id}
            value={content}
            onChange={(event) => onContentChange(event.target.value)}
            className="min-h-56 font-mono text-xs"
            spellCheck={false}
            required
          />
        )}
      </LabeledEditorField>
    </>
  );
}

/** An entry type a tree offers, named by its own add button. */
type TreeEntryKind<Entry> = {
  label: string;
  Icon: LucideIcon;
  placeholder: string;
  create: () => Entry;
};

type TreeEditing<Entry extends TreeEntry> = {
  legend: string;
  hint: string;
  kinds: TreeEntryKind<Entry>[];
  kindOf: (entry: Entry) => TreeEntryKind<Entry>;
  /** An entry's children, or undefined when it can't hold any. */
  children: (entry: Entry) => readonly Entry[] | undefined;
  nameClassName?: string;
};

const FOLDER: TreeEntryKind<FileTreeEntry> = {
  label: "Folder",
  Icon: Folder,
  placeholder: "Folder name or root path",
  create: () => ({ kind: "folder", name: "", children: [] }),
};
const FILE: TreeEntryKind<FileTreeEntry> = {
  label: "File",
  Icon: File,
  placeholder: "File name or path",
  create: () => ({ kind: "file", name: "" }),
};
const FILE_TREE: TreeEditing<FileTreeEntry> = {
  legend: "File trees",
  hint: "Use separate roots when the target paths do not need a shared ancestor.",
  kinds: [FOLDER, FILE],
  kindOf: (entry) => (entry.kind === "folder" ? FOLDER : FILE),
  children: (entry) => (entry.kind === "folder" ? entry.children : undefined),
  nameClassName: "font-mono",
};

const CONCEPT: TreeEntryKind<DomainTreeEntry> = {
  label: "Concept",
  Icon: Box,
  placeholder: "Domain concept",
  create: () => ({ name: "" }),
};
const DOMAIN_TREE: TreeEditing<DomainTreeEntry> = {
  legend: "Domain trees",
  hint: "Use separate roots for independent conceptual hierarchies.",
  kinds: [CONCEPT],
  kindOf: () => CONCEPT,
  children: (entry) => entry.children ?? [],
};

/* oxlint-disable react/no-array-index-key -- Tree entries are controlled authored detail, not identity-bearing entities. */
function TreeFields<Entry extends TreeEntry>({
  tree,
  roots,
  onChange,
}: {
  tree: TreeEditing<Entry>;
  roots: Entry[];
  onChange: (roots: Entry[]) => void;
}) {
  return (
    <fieldset className="space-y-2.5">
      <legend className="text-xs font-medium">{tree.legend}</legend>
      <p className="text-[10.5px] leading-relaxed text-muted-foreground">{tree.hint}</p>
      <div className="space-y-2">
        {roots.map((root, index) => (
          <TreeEntryFields
            key={index}
            tree={tree}
            entry={root}
            location={`Root ${index + 1}`}
            canRemove={roots.length > 1}
            onChange={(next) =>
              onChange(
                roots.map((candidate, candidateIndex) =>
                  candidateIndex === index ? next : candidate,
                ),
              )
            }
            onRemove={() => onChange(roots.filter((_, candidateIndex) => candidateIndex !== index))}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {tree.kinds.map((kind) => (
          <Button
            key={kind.label}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onChange([...roots, kind.create()])}
          >
            <kind.Icon className="size-3.5" />
            {`Add ${kind.label.toLowerCase()} root`}
          </Button>
        ))}
      </div>
    </fieldset>
  );
}

function TreeEntryFields<Entry extends TreeEntry>({
  tree,
  entry,
  location,
  canRemove,
  onChange,
  onRemove,
}: {
  tree: TreeEditing<Entry>;
  entry: Entry;
  location: string;
  canRemove: boolean;
  onChange: (entry: Entry) => void;
  onRemove: () => void;
}) {
  const kind = tree.kindOf(entry);
  const children = tree.children(entry);

  function changeChildren(next: Entry[]) {
    onChange({ ...entry, children: next });
  }

  return (
    <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/10 p-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <kind.Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <Input
          aria-label={`${location} ${kind.label.toLowerCase()} name`}
          value={entry.name}
          onChange={(event) => onChange({ ...entry, name: event.target.value })}
          placeholder={kind.placeholder}
          className={cn("min-w-0 flex-1", tree.nameClassName, "text-xs")}
          required
        />
        <TreeChangeSelect
          location={location}
          change={entry.change}
          onChange={(change) => onChange({ ...entry, change })}
        />
        <StepButton label={`Remove ${location}`} disabled={!canRemove} onClick={onRemove}>
          <Trash2 className="size-3" />
        </StepButton>
      </div>
      {children && (
        <div className="ml-[0.4375rem] space-y-1.5 border-l border-border/70 pl-[0.8125rem]">
          {children.map((child, index) => (
            <TreeEntryFields
              key={index}
              tree={tree}
              entry={child}
              location={`${location}, item ${index + 1}`}
              canRemove
              onChange={(next) =>
                changeChildren(
                  children.map((candidate, candidateIndex) =>
                    candidateIndex === index ? next : candidate,
                  ),
                )
              }
              onRemove={() =>
                changeChildren(children.filter((_, candidateIndex) => candidateIndex !== index))
              }
            />
          ))}
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {tree.kinds.map((kind) => (
              <Button
                key={kind.label}
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => changeChildren([...children, kind.create()])}
              >
                <Plus className="size-3" />
                {kind.label}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function TreeChangeSelect({
  location,
  change,
  onChange,
}: {
  location: string;
  change?: TreeChange;
  onChange: (change: TreeChange | undefined) => void;
}) {
  return (
    <Select
      items={TREE_CHANGE_CHOICES}
      value={change ?? "unchanged"}
      onValueChange={(next: TreeChange | "unchanged") =>
        onChange(next === "unchanged" ? undefined : next)
      }
    >
      <SelectTrigger aria-label={`${location} change`} className="w-28 shrink-0">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {Object.entries(TREE_CHANGE_CHOICES).map(([value, label]) => (
          <SelectItem key={value} value={value}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
/* oxlint-enable react/no-array-index-key */

function StepButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
    >
      {children}
    </button>
  );
}

function normalizeExhibit(draft: ExhibitUpdate): ExhibitUpdate {
  const title = draft.title.trim();
  const description = draft.description?.trim();
  const source = draft.source?.trim();
  const common = {
    title,
    change: draft.change,
    ...(description ? { description } : {}),
    ...(source ? { source } : {}),
  };
  if (draft.kind === "pseudocode") {
    const language = draft.language?.trim();
    return {
      ...common,
      kind: "pseudocode",
      ...(language ? { language } : {}),
      content: draft.content,
    };
  }
  if (draft.kind === "image") {
    return {
      ...common,
      kind: "image",
      uri: draft.uri.trim(),
      altText: draft.altText.trim(),
    };
  }
  if (draft.kind === "tree") {
    return draft.type === "files"
      ? {
          ...common,
          kind: "tree",
          type: "files",
          roots: draft.roots.map(normalizeFileTreeEntry),
        }
      : {
          ...common,
          kind: "tree",
          type: "domain",
          roots: draft.roots.map(normalizeDomainTreeEntry),
        };
  }
  if (draft.kind === "flow") {
    return {
      ...common,
      kind: "flow",
      nodes: draft.nodes,
      connections: draft.connections,
      paths: draft.paths,
      ...(draft.regions ? { regions: draft.regions } : {}),
    };
  }
  if (draft.kind === "prototype") {
    return "uri" in draft
      ? {
          ...common,
          kind: "prototype",
          uri: draft.uri.trim(),
        }
      : {
          ...common,
          kind: "prototype",
          content: draft.content,
        };
  }
  return draft;
}

function normalizeFileTreeEntry(entry: FileTreeEntry): FileTreeEntry {
  const common = {
    name: entry.name.trim(),
    ...(entry.change ? { change: entry.change } : {}),
  };
  return entry.kind === "folder"
    ? {
        ...common,
        kind: "folder",
        children: entry.children.map(normalizeFileTreeEntry),
      }
    : { ...common, kind: "file" };
}

function normalizeDomainTreeEntry(entry: DomainTreeEntry): DomainTreeEntry {
  const children = entry.children?.map(normalizeDomainTreeEntry);
  return {
    name: entry.name.trim(),
    ...(entry.change ? { change: entry.change } : {}),
    ...(children?.length ? { children } : {}),
  };
}
