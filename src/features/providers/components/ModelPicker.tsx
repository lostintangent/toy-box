import { ChevronDown } from "lucide-react";
import { Fragment } from "react";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import {
  modelConfiguration,
  formatReasoningEffort,
  modelCatalogKey,
  modelConfigurationKey,
  type ModelConfiguration,
  type Model,
} from "../model";

const TOKEN_WINDOW_FORMATTER = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 2,
});

function findModel(models: readonly Model[], configuration: ModelConfiguration) {
  return models.find((model) => modelCatalogKey(model) === modelConfigurationKey(configuration));
}

function ModelPicker({
  models,
  value,
  onValueChange,
}: {
  models: readonly Model[];
  value: ModelConfiguration;
  onValueChange: (value: ModelConfiguration) => void;
}) {
  if (models.length === 0) return null;

  const selectedModelName = findModel(models, value)?.name ?? value.name;
  const selectedValue = modelConfigurationKey(value);
  const groups = new Map<string, Model[]>();
  for (const model of models) {
    const group = groups.get(model.provider);
    if (group) group.push(model);
    else groups.set(model.provider, [model]);
  }
  const selectModel = (key: string) => {
    const model = models.find((candidate) => modelCatalogKey(candidate) === key)!;
    onValueChange(modelConfiguration(model, value));
  };

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="sm" className="h-6 gap-1 px-2 text-xs" />}
      >
        {selectedModelName}
        <ChevronDown className="h-3 w-3 opacity-50" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {[...groups].map(([provider, group], index) => (
          <Fragment key={provider}>
            {index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuRadioGroup value={selectedValue} onValueChange={selectModel}>
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                {group[0].providerName ?? provider}
              </DropdownMenuLabel>
              {group.map((model) => (
                <DropdownMenuRadioItem
                  key={modelCatalogKey(model)}
                  value={modelCatalogKey(model)}
                  className="text-xs"
                >
                  {model.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ModelOptionsPicker({
  models,
  value,
  onValueChange,
}: {
  models: readonly Model[];
  value: ModelConfiguration;
  onValueChange: (value: ModelConfiguration) => void;
}) {
  const model = findModel(models, value);
  if (!model) return null;
  const { reasoningEffort, contextTier } = modelConfiguration(model, value);
  const supportedReasoningEfforts = model.supportedReasoningEfforts ?? [];
  if (supportedReasoningEfforts.length === 0 || !reasoningEffort) return null;

  const supportedContextTiers = model.supportedContextTiers ?? [];

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="sm" className="h-6 gap-1 px-2 text-xs" />}
      >
        {formatReasoningEffort(reasoningEffort)}
        <ChevronDown className="h-3 w-3 opacity-50" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup
          value={reasoningEffort}
          onValueChange={(selected) => onValueChange({ ...value, reasoningEffort: selected })}
        >
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            Reasoning effort
          </DropdownMenuLabel>
          {supportedReasoningEfforts.map((effort) => (
            <DropdownMenuRadioItem key={effort} value={effort} className="text-xs">
              {formatReasoningEffort(effort)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>

        {supportedContextTiers.length > 0 && contextTier && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuRadioGroup
              value={contextTier}
              onValueChange={(selected) => onValueChange({ ...value, contextTier: selected })}
            >
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                Context window
              </DropdownMenuLabel>
              {supportedContextTiers.map(({ name, tokenWindow }) => (
                <DropdownMenuRadioItem key={name} value={name} className="text-xs">
                  {TOKEN_WINDOW_FORMATTER.format(tokenWindow)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ModelConfigurationPicker({
  models,
  value,
  onValueChange,
}: {
  models: readonly Model[];
  value: ModelConfiguration;
  onValueChange: (value: ModelConfiguration) => void;
}) {
  return (
    <>
      <ModelPicker models={models} value={value} onValueChange={onValueChange} />
      <ModelOptionsPicker models={models} value={value} onValueChange={onValueChange} />
    </>
  );
}
