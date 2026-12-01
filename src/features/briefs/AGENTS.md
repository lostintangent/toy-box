# Briefs

A brief is one strict `.brief` document that carries a consequential change from research to execution. Its sections take derived roles: findings preserve the settled facts that shape the change, description, definition, and resolution sections form the effective spec, and top-level plan sections form an optional plan that makes a settled spec executable. These roles are readings of one sequence of sections, not stored wrappers or prescribed layouts. Research is the process that produces findings, not a lifecycle state, and there is no review state or alternate editor mode.

The format is specified once, in the create skill's references, which every authoring agent reads: [`schema.md`](server/skills/create-toy-box-brief/references/schema.md) covers the document, its sections, and the derived spec, and [`plan.md`](server/skills/create-toy-box-brief/references/plan.md) covers steps, phases, derived plan state, and execution. `model/schema.test.ts` parses the worked example against the runtime schema.

## Where it ends

`model/` is the pure domain: the strict schema with parsing and serialization, reads, spec and plan algebra, validation, and immutable edits. Editor surfaces import it only through `model/index.ts`. Rendering may ask the model for a projection but never reimplements spec or plan state, flow traversal, implementation coverage, repair, or ordering, so the editor, its inspector, and agents share one interpretation. Runtime dependencies inside `model/` stay acyclic, and imports back into the schema are type-only.

`BriefEditor` is host-neutral and depends on neither Files nor Workers. It takes content, a revision, editability, pending actions, the owning agent's activity, and callbacks for content changes and actions. Its only host is the Files `.brief` kind ([`../files/components/editor/kinds/brief/`](../files/components/editor/kinds/brief/)), which maps the file lifecycle into that contract and turns each `BriefAction` into a file worker whose prompt names a bundled skill workflow.

The feature bundles two agent skills in `server/skills/`: `create-toy-box-brief` for authoring and the editor's section, question, and record actions, and `execute-toy-box-brief` for executing a plan and reviewing its outcome.

## How a brief unfolds

1. **Research.** An agent records only settled, source-backed facts as findings. Unsettled facts stay as questions.
2. **Settle.** Questions are answered and decisions decided, by an agent or by the user in the editor, until the spec settles.
3. **Plan.** Plan steps implement every current requirement. A brief can execute only when its spec is settled and fully planned and its plan isn't complete.
4. **Execute.** A worker follows `execute-toy-box-brief` and advances step status in the file as it goes. An agent may also execute without an editor action, so the editor derives whether a plan is running from the pending action and the owning agent's activity.
5. **Review the outcome.** A completed plan offers an optional review, which leaves it complete or appends unstarted work, so the same plan becomes executable again.

## Invariants

- The schema is strict and current. There is no legacy parser or compatibility shape, so a format change migrates existing briefs by hand.
- Tabs are presentation only. Tab selection is browser-local, while parsing, workers, inspection, and derived spec and plan state always read the whole document.
- A removal repairs every reference it invalidates before the next document is observable, and a brief always keeps at least one section.

## Changing it safely

The skills are the format's contract with agents. When the model changes, update the create skill's `SKILL.md`, `references/schema.md`, `references/plan.md`, and `references/example.brief` in the same change, and update `execute-toy-box-brief` when execution changes. A new `BriefAction` also needs its prompt in the Files adapter and a workflow in the skill that prompt names.
