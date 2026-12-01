# Golden Tests

Golden tests protect a central Toy Box promise: Copilot activity produces the same session whether
it is watched live or reconstructed from history. They play back real, sanitized Copilot sessions
through production history, projector, reducer, and runtime code with narrow boundary mocks, then
lock each result with Bun snapshots. Unit tests stay beside their source files to localize
failures; these exercise the whole pipeline in both consumption modes, and each file's header says
which.

Both modes assert named invariants before snapshotting their complete output. An invariant failure
explains which contract broke, and the snapshot diff shows where the pipeline changed. Shared
conversation-shape invariants, including subagent grouping, must agree across both modes because
they use the same projector and reducer.

When mocking modules here, provide their complete export surface. Bun's `mock.module` stays active
for the test process, so a partial replacement can corrupt unrelated suites.

## Updating snapshots

After an intentional behavior change, run `bun test -u` and review the `.snap` diff like any other
code change. Accepting a snapshot doesn't replace checking the named invariants.

## Adding a fixture

Fixtures are contiguous, sanitized slices of real `events.jsonl` logs. Truncate user content and
remove `encryptedContent`, `reasoningOpaque`, and `toolTelemetry` before committing them.

When Toy Box misrenders a real session, curate the smallest event slice that preserves the
behavior, add named invariants for the regression, and snapshot the complete result.
`fixtures/subagents.jsonl` is the canonical complex fixture: parallel background agents, todo SQL,
failure, compaction, and interleaved subagent activity.
