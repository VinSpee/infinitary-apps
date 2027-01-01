# Programs

A program is a task whose steps a script decides: a crewmate writes plain JavaScript, and the host runs it, filing each part as a child task and handing the script each part's checked result.

## Intended use

Compose loops, parallel fan-outs, retries and typed answers when a script can decide the steps, as one task the host runs.
The shapes a crewmate is served are the workflow, the loop, the audit, deep research, the migration and the gather; a crewmate starts one on its own when its goal needs a few parts that need nothing from each other, each needing a crewmate of its own (`start_program`'s description); for "use a workflow", a loop toward a stop condition, an audit, deep research and a migration of each item, the first mate spawns one crewmate nudged to use `start_program`, and the crewmate writes and starts the program, when-ready with no parent.
A program is the agent's reach, not a sequence runner: the host learns no workflow's name, runs what the crewmate wrote, and checks only typed facts.

## When to use it, and when not

Use a program when the next step follows mechanically from earlier results: a fixed loop, a fan-out with `Promise.all`, a chain of parts that each continue the last one's commits.
When the steps need judgment between them, or the captain's choice between them, instructions alone suffice: a parent with child steps the first mate starts on each wake ([tasks.md](tasks.md), [sequences](../docs/sequences.md)).
When one piece of work suffices, spawn one task; a program with one part adds nothing.
Do not build a feature-specific runner, step table or scheduler for a repeated shape: write the shape in the Programs crew skill and let a crewmate start it as a program.
Do not ask a program to classify or judge in code: `ask()` is a typed model read ([decision-questions.md](decision-questions.md)), and a part is a crewmate.
Task relation semantics (parent, `blocks`, basis, `branch_from`, typed results) are owned by [tasks.md](tasks.md); a program only uses them.

## Owner and entry points

`ProgramRunner` ([`../src/core/program/programRunner.ts`](../src/core/program/programRunner.ts)) runs each program and answers its host-function messages through a `ProgramHost`, which the crew's `CrewPrograms`, in the same file, supplies; the crew supervisor composes both.
Filing checks: `programRefusal` and `callDigest` in [`../src/core/program/programScript.ts`](../src/core/program/programScript.ts), and `programShape` in [`../src/core/program/programRunner.ts`](../src/core/program/programRunner.ts).
`ask()`: `askJson` and `parseAnswer` in [`../src/core/program/programAsk.ts`](../src/core/program/programAsk.ts), over `ProgramQuestions.answerJson` in [`../src/core/program/programQuestions.ts`](../src/core/program/programQuestions.ts), which asks the person's own models and never a decision model.
The process: [`../src/core/program/programProcess.ts`](../src/core/program/programProcess.ts) (an Electron utility process from [`../src/main/host/programProcess.ts`](../src/main/host/programProcess.ts) in the app, a plain fork in tests), with messages in [`../src/core/program/programProtocol.ts`](../src/core/program/programProtocol.ts).
The fact on the task: `shape.program` (`{script, args?, bound}`) in [`../src/shared/routingPolicy.ts`](../src/shared/routingPolicy.ts); the start is `start_program`, answered by `CrewmatePrograms` in [`../src/core/orchestrator/crewmatePrograms.ts`](../src/core/orchestrator/crewmatePrograms.ts); when a crewmate starts one on its own is the standing rule in `start_program`'s description in [`../src/core/pi/crewmateTaskTools.ts`](../src/core/pi/crewmateTaskTools.ts); the dialect, the shapes and the bound have their one home in the Programs runbook's crew skill, [`../resources/runbooks/programs/skills/programs/SKILL.md`](../resources/runbooks/programs/skills/programs/SKILL.md), read on demand; and where the first mate sends the ask is its guide.

## Operations and lifecycle

The dialect, in Infinitary's own names (a Claude workflow script is not promised to run unchanged):

- `task(prompt, {label, schema, from, after, intelligence, model})` files one part and resolves to its checked result, its report text, or `null` when the part was dropped.
- `intelligence` chooses a slot per part; with neither it nor `model`, ordinary routing chooses, and premium needs the captain's `premium_ask` on the program.
- `model` names the captain's model for a part instead, routed as `override_model_id` (R0); never beside `intelligence`, and a model placed at premium needs the program's `premium_ask`, checked when the part is filed, before Automatic chooses a computer and at every session open that may make a new conversation.
- `from` names the earlier part whose last commit the part starts at (its `branch_from`); `after` names parts it builds on, each a `blocks` link.
- `ask(prompt, schema)` is one tool-less typed read; `log(text)` and `phase(name)` write the program's timeline; `args` is the JSON it was filed with.

A program is open on the graph like any task, found on the task of the crewmate that started it, which waits on it until it closes, start and merge alike, and starts by its start policy; the ready sweep runs it (`dispatchQueuedTask`), and running a program that already runs does nothing.
It counts as started when the runner first runs it (`TaskService.starts.markProgramStarted`), never by `startedAt`.
A part is a child task filed when-ready as an internal step,
local-only,
with no pull request or merge card;
its report that carries the awaited answer closes it done with no wake (report-sort row 2b,
`program-part`) unless the part closed a consent card of its own unanswered in that turn (row 2d,
`consent-closed`).
The task record is the journal: each part's `program_part` (call number, digest, label, and any level or model), each ask's answer and each log line's number.
After a quit the script replays from the top, and a call whose digest matches an unconsumed recorded one takes the recorded answer instead of running again.
The script's realm has no require, files, network or timers, and `Date.now()`, argument-less `new Date()` and `Math.random()` throw, so a replay makes the same calls.
When the script returns, unawaited parts are dropped and the returned value, checked against the program's own `result_schema` when declared, is its result; the program closes done.
Its branch is only the part its script names in the returned `branch`; the host never picks one, and a shipping task names that part in `branch_from`.

## Authority

Starting a program is consent like a follow-up: the captain's ask that led to the crewmate's task is its consent, and no card is put up per run.
`bound` is the captain's consent to the total number of `task()` calls; the crewmate proposes it, and asks the captain on its own card first when it is large, which is the crewmate's judgment.
A call past the bound is held under the `program-bound` soft hold ([`../src/shared/holds.ts`](../src/shared/holds.ts)); the crewmate that started it hears it and, on the captain's words, raises it with `start_program`, or the first mate with `update_task program_bound` on a turn carrying the captain's words.
A program's part starts no program.
Parts open at once follow this computer's processors (`PROGRAM_PARTS_CAP`), a physical limit, not a verdict.
The realm bounds the script but is not a security boundary, since its author is the app's own agent.

## Compositions

- Parts are ordinary child tasks, so the record, follow-ups, holds and settle rules apply to them unchanged ([tasks.md](tasks.md)).
- Activity folds a program and its parts into one progress row, and the task board folds them into the program tile; Find still reaches a part, and each part keeps its full record.
- `ask()` reuses the decision models' one-question session ([decision-questions.md](decision-questions.md)).
- A part's result shape and branch hand-off reuse `result_schema` and `branch_from`.
- The `program-part`, `program-bound` and `program-ended` wakes ride the durable inbox ([report sort](../docs/report-sort.md), [inbox](../docs/inbox.md)).

## Failure and recovery

Filing refuses as tool text with nothing filed: a script that does not compile as an async function body or imports code, non-JSON `args`, a `bound` under 1, no project, the personal workspace, its own `branch_from`, or an app with no program process.
A `task()` call naming an unknown label, or a part that cannot be filed, throws into the script's await.
`ask()` asks once more with why when the answer does not parse or fit, then answers `null`.
A thrown error, a result that does not fit, or a `branch` naming no part that finished done closes the program dropped as failed, with the reason; the crewmate waiting on it hears the end once as its wait's end, or the first mate (`program-ended`) when none waits.
A quit reruns the program at the next start and replays its journal; compaction never folds the journal.
`update_task drop` stops the process, drops started parts with their work saved, and drops the program.

## Uses

- Loop toward a goal: one part per round, each `from` the last round, until a round reports `done` (served shape; replay fixture `oct22-program`).
- Audit: finders in parallel, then a verifier per finding.
- Deep research: a part per question in parallel, then one writer `after` them all.
- Migrate: a part per item, each `from` the previous item.

## Checks

- [`../src/core/program/programScript.test.ts`](../src/core/program/programScript.test.ts): refusals and the digest.
- [`../src/core/program/programRunner.test.ts`](../src/core/program/programRunner.test.ts): answers, the realm's missing clock, replay after a quit, the bound and its raise.
- [`../src/core/program/programAsk.test.ts`](../src/core/program/programAsk.test.ts): parsing and the retry.
- [`../src/core/orchestrator/reportSort.test.ts`](../src/core/orchestrator/reportSort.test.ts) (row 2b), [`../src/core/orchestrator/crewPrograms.test.ts`](../src/core/orchestrator/crewPrograms.test.ts) and [`../src/core/orchestrator/crewmatePrograms.test.ts`](../src/core/orchestrator/crewmatePrograms.test.ts) (a crewmate's start).
- [`../tests/e2e/program-run.spec.ts`](../tests/e2e/program-run.spec.ts) and [`../tests/firstmate-fixed-context.test.ts`](../tests/firstmate-fixed-context.test.ts) (the served guide's size).

## Where the detail lives

Programs (a script the host runs as a task, its dialect, the runner, its parts, the journal and replay, its bounds) `docs/programs.md`.
Sections of [programs](../docs/programs.md): "Starting a program", "Filing a program", "The dialect", "The shapes a crewmate is served", "The runner", "Parts", "The journal and replay", "Bounds", "The end", "Tests".
[Sequences](../docs/sequences.md), "The decision", for where programs stop and guidance begins.
