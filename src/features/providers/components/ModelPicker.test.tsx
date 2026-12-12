import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelConfigurationPicker } from "./ModelPicker";

type PickerModel = Parameters<typeof ModelConfigurationPicker>[0]["models"][number];

function renderPicker(overrides: Partial<PickerModel>) {
  const selectedModel: PickerModel = {
    id: "gpt-5",
    provider: "copilot",
    name: "GPT-5",
    ...overrides,
  };
  return renderToStaticMarkup(
    <ModelConfigurationPicker
      models={[selectedModel]}
      value={{ provider: selectedModel.provider, name: selectedModel.id }}
      onValueChange={() => {}}
    />,
  );
}

describe("ModelConfigurationPicker", () => {
  test("summarizes a model's default effort, including one it doesn't know", () => {
    const trigger = renderPicker({
      supportedReasoningEfforts: ["low", "future_effort"],
      defaultReasoningEffort: "future_effort",
    });
    expect(trigger).toContain("Future Effort");
  });

  test("summarizes reasoning effort without the context window", () => {
    const trigger = renderPicker({
      supportedReasoningEfforts: ["high"],
      defaultReasoningEffort: "high",
      supportedContextTiers: [
        { name: "default", tokenWindow: 264_000 },
        { name: "future_tier", tokenWindow: 1_000_000 },
      ],
    });
    expect(trigger).toContain("High");
    expect(trigger).not.toMatch(/264K|1M/);
  });
});
