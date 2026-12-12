import { useState, type FormEvent, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Skeleton } from "@/shared/ui/skeleton";
import { Textarea } from "@/shared/ui/textarea";
import { SessionLocationPicker } from "@sessions/components/location/SessionLocationPicker";
import { normalizeModelConfiguration, type ModelConfiguration } from "@providers/model";
import { ModelConfigurationPicker } from "@providers/components/ModelPicker";
import { useModels } from "@providers/useModels";
import { automationMutations } from "../mutations";
import {
  type Automation,
  type AutomationOptions,
  type ScheduleDraft,
  automationOptionsSchema,
  cronToSchedule,
  scheduleToCron,
} from "../model";
import { AutomationScheduleEditor } from "./AutomationScheduleEditor";

type AutomationForm = Omit<AutomationOptions, "model" | "cron"> & {
  model: ModelConfiguration | null;
  schedule: ScheduleDraft;
};

export function AutomationDialog({
  automation,
  open,
  onOpenChange,
}: {
  automation?: Automation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { models, defaultModel } = useModels();
  const saveMutation = useMutation(automationMutations.save(automation?.id));
  const [form, setForm] = useState<AutomationForm>(() => ({
    title: automation?.title ?? "",
    prompt: automation?.prompt ?? "",
    // A saved model always survives; a new one takes the default once models load.
    model: automation ? normalizeModelConfiguration(models, automation.model) : defaultModel,
    schedule: cronToSchedule(automation?.cron ?? "0 9 * * *"),
    cwd: automation?.cwd,
  }));
  const selectedModel = form.model ?? defaultModel;
  const cron = scheduleToCron(form.schedule);
  const options = automationOptionsSchema.safeParse({
    title: form.title,
    prompt: form.prompt,
    model: selectedModel,
    cron,
    cwd: form.cwd?.trim() || undefined,
  });
  const cronError = options.error?.issues.some((issue) => issue.path[0] === "cron")
    ? cron.trim()
      ? "Enter a valid 5-field cron expression."
      : "Cron is required."
    : null;

  function updateForm(patch: Partial<AutomationForm>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!options.success) return;
    saveMutation.mutate(options.data, { onSuccess: () => onOpenChange(false) });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined}>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>{automation ? "Edit automation" : "Create automation"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <AutomationField label="Title">
              <Input
                value={form.title}
                onChange={(event) => updateForm({ title: event.target.value })}
                placeholder="Automation title"
              />
            </AutomationField>
            <AutomationField label="Prompt">
              <Textarea
                value={form.prompt}
                onChange={(event) => updateForm({ prompt: event.target.value })}
                className="min-h-24 max-h-48 overflow-y-auto"
                placeholder="Summarize the repo status and open risks."
              />
            </AutomationField>
            <div className="space-y-1">
              <p className="text-sm font-medium">Model</p>
              {selectedModel ? (
                <div className="flex items-center gap-1 rounded-md border border-border/70 bg-muted/20 p-2">
                  <ModelConfigurationPicker
                    models={models}
                    value={selectedModel}
                    onValueChange={(model) => updateForm({ model })}
                  />
                </div>
              ) : (
                <Skeleton className="h-10 w-full rounded-md" />
              )}
            </div>
            <AutomationDirectoryPicker value={form.cwd} onChange={(cwd) => updateForm({ cwd })} />
            <AutomationScheduleEditor
              value={form.schedule}
              onChange={(schedule) => updateForm({ schedule })}
              error={cronError}
            />
          </div>
          {saveMutation.error && (
            <p className="text-sm text-destructive">{saveMutation.error.message}</p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={saveMutation.isPending || !options.success}>
              {saveMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {automation ? "Save" : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AutomationField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-sm font-medium">{label}</span>
      {children}
    </label>
  );
}

function AutomationDirectoryPicker({
  value,
  onChange,
}: {
  value?: string;
  onChange: (cwd?: string) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium">Working directory (optional)</p>
      <div className="flex items-center gap-2 rounded-md border border-border/70 bg-muted/20 p-1">
        <SessionLocationPicker
          value={value ?? null}
          onValueChange={(cwd) => onChange(cwd ?? undefined)}
          className="h-8 min-w-0 flex-1 max-w-none justify-start px-2 text-sm"
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 px-2"
          disabled={!value}
          onClick={() => onChange(undefined)}
        >
          Clear
        </Button>
      </div>
    </div>
  );
}
