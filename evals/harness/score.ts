import type { Report, Run, Scenario } from ".";

type Scored = Report["arms"][number]["runs"][number];

/** A run's verdicts and measures. Only completed runs are scored, and a criterion whose step was
 *  never sent doesn't apply. */
export function score(run: Run, scenario: Scenario<any, any, any>): Scored {
  const { id, outcome } = run;
  if (outcome !== "completed") return { id, outcome, verdicts: {}, measures: {} };
  const view = scenario.adapter.view(run);
  const reached = (step: string) =>
    step === "run" || step === "kickoff" || run.steps.some((sent) => sent.id === step);
  const { criteria, measures } = scenario.scorecard;
  return {
    id,
    outcome,
    verdicts: Object.fromEntries(
      criteria.map(({ id, step, check }) => [id, reached(step) ? check(view) : null]),
    ),
    measures: Object.fromEntries(measures.map(({ id, measure }) => [id, measure(view)])),
  };
}

/** Scores runs pooled from results folders, with their arms in the order of their first run. It
 *  refuses runs that can't be compared: one arm name with two specs, another scenario or revision,
 *  or completed runs that sent different steps. Each arm is compared with its baseline, the first
 *  arm before it on the same model, or failing that on the same tree, by the noise rule. */
export function compare(runs: Run[], scenario: Scenario<any, any, any>): Report {
  const sent = ({ steps }: Run) => steps.map(({ id }) => id).join(", ");
  const completed = runs.find(({ outcome }) => outcome === "completed");
  for (const run of runs) {
    const first = runs.find(({ arm }) => arm === run.arm)!;
    if (run.spec !== first.spec)
      throw new Error(
        `${first.id} and ${run.id} are both ${run.arm} but ran ${first.spec} and ${run.spec}`,
      );
    if (run.scenario !== scenario.name || run.revision !== runs[0]!.revision)
      throw new Error(
        `${run.id} ran ${run.scenario} revision ${run.revision}, not ${runs[0]!.revision}`,
      );
    if (run.outcome === "completed" && sent(run) !== sent(completed!))
      throw new Error(`${completed!.id} and ${run.id} sent different steps`);
  }
  const arms = [...new Set(runs.map(({ arm }) => arm))].map((name) => {
    const own = runs.filter(({ arm }) => arm === name).map((run) => score(run, scenario));
    const medians = scenario.scorecard.measures.map(({ id }) => [id, median(own, id)]);
    return {
      name,
      spec: runs.find(({ arm }) => arm === name)!.spec,
      runs: own,
      medians: Object.fromEntries(medians),
    };
  });
  const comparisons = arms.flatMap((arm, index) => {
    const earlier = arms.slice(0, index);
    const baseline =
      earlier.find((other) => model(other) === model(arm)) ??
      earlier.find((other) => tree(other) === tree(arm));
    return baseline
      ? scenario.scorecard.criteria.flatMap(({ id }) => {
          const verdict = noise(tally(baseline, id), tally(arm, id));
          return verdict
            ? [{ arm: arm.name, baseline: baseline.name, criterion: id, verdict }]
            : [];
        })
      : [];
  });
  return { arms, comparisons };
}

/** The noise rule: pass rates that differ by two runs' worth of the smaller arm, either way, are
 *  outside noise, and fewer than 3 scored runs on either side can't tell. A criterion neither arm
 *  was scored on isn't compared. */
function noise(baseline: Tally, arm: Tally): Report["comparisons"][number]["verdict"] | undefined {
  if (!baseline.scored && !arm.scored) return undefined;
  const runs = Math.min(baseline.scored, arm.scored);
  if (runs < 3) return "too few runs";
  // The rate gap times the smaller arm, cross-multiplied so integers can't round under 2.
  const gap = arm.passes * baseline.scored - baseline.passes * arm.scored;
  const most = Math.max(baseline.scored, arm.scored);
  return Math.abs(gap) < 2 * most ? "within noise" : gap < 0 ? "worse" : "better";
}

/** An arm's spec is `<tree>:<provider>/<model>[@<effort>]`. */
const tree = ({ spec }: { spec: string }) => spec.slice(0, spec.lastIndexOf(":"));
const model = ({ spec }: { spec: string }) => spec.slice(spec.lastIndexOf(":") + 1);

/** Each arm's outcomes, so it's plain how many runs it took to get the completed ones, then each
 *  criterion's passes over the runs it was scored in, each measure's median, the comparisons
 *  outside noise and the predictions to check them against. */
export function print(report: Report, scenario: Scenario<any, any, any>, predictions: string[]) {
  const { criteria, measures } = scenario.scorecard;
  const row = (cell: (arm: Report["arms"][number]) => string) =>
    Object.fromEntries(report.arms.map((arm) => [arm.name, cell(arm)]));
  const outcomes = ["completed", "stalled", "failed", "interrupted", "invalid"] as const;
  console.table({
    ...Object.fromEntries(
      outcomes.map((outcome) => [
        `${outcome} runs`,
        row(({ runs }) => String(runs.filter((run) => run.outcome === outcome).length)),
      ]),
    ),
    ...Object.fromEntries(
      criteria.map(({ id }) => [
        id,
        row((arm) => `${tally(arm, id).passes}/${tally(arm, id).scored}`),
      ]),
    ),
    ...Object.fromEntries(
      measures.map(({ id }) => [id, row(({ medians }) => medians[id]?.toFixed(1) ?? "-")]),
    ),
  });
  const pairs = new Set(report.comparisons.map(({ arm, baseline }) => `${arm} with ${baseline}`));
  const outside = report.comparisons.filter(({ verdict }) => verdict !== "within noise");
  const governs = (id: string) => criteria.find((criterion) => criterion.id === id)!.governs;
  console.log(
    [
      pairs.size ? `Compared ${[...pairs].join(", ")}.` : "No arm has a baseline to compare with.",
      ...(outside.length
        ? outside.map(
            ({ arm, baseline, criterion, verdict }) =>
              `  ${criterion} ${arm} vs ${baseline}: ${verdict}. ${governs(criterion)}`,
          )
        : pairs.size
          ? ["  Every comparison is within noise."]
          : []),
      "",
      "Predictions:",
      ...predictions.map((prediction) => `  - ${prediction}`),
    ].join("\n"),
  );
}

type Tally = { passes: number; scored: number };

/** Passes over the completed runs a criterion applied to. */
function tally({ runs }: Report["arms"][number], id: string): Tally {
  const scored = runs.map(({ verdicts }) => verdicts[id]).filter((verdict) => verdict != null);
  return { passes: scored.filter((verdict) => verdict === true).length, scored: scored.length };
}

function median(runs: Scored[], id: string) {
  const values = runs.flatMap(({ measures }) => measures[id] ?? []).sort((a, b) => a - b);
  const middle = values.length / 2;
  if (!values.length) return undefined;
  return values.length % 2
    ? values[Math.floor(middle)]
    : (values[middle - 1]! + values[middle]!) / 2;
}
