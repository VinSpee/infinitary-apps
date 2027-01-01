# Integration files that run alone

Repo rule: this is how this repository's tests run, and no app behavior reads it.

Linux runs four integration files side by side (`integrationWorkers` in `scripts/job-cores.ts`).
GitHub's hosted Ubuntu runner has four cores,
15,980 MiB of memory and 3,070 MiB of swap.
Vitest's own process takes about 1,900 MiB of it beside these files and the rest of the machine about 450,
so four files fit when together they hold at most about 13,600 MiB,
3,400 each,
the programs they start included.
A file that holds more runs with no other file beside it.

One file holds more and still runs beside others.
`tests/catalog-merges.test.ts` holds about 4,000 MiB while it bundles the phone's word catalog,
and takes about a quarter of an hour,
which would be added whole to its group's time if it ran alone.
It fits beside the three next largest,
`src/core/core.outsidePlaces.integration.test.ts` at 3,400 MiB,
`tests/journey-groups.test.ts` at 3,300 and `tests/heavy-run-place.test.ts` at 3,200:
in two measured runs the four together left at least 3,500 MiB free.

`integrationAlone` in `vitest.config.ts` lists the files that run alone.
They run as the project `integration-alone`:
one worker,
in a group Vitest starts once `integration` has ended and ends before `probe` starts.
Every command that runs `integration` runs it too,
and a bare file path finds it.
`tests/integration-alone.test.ts` holds the project to one file at a time,
and every file of the integration list to exactly one project.

| File | Most memory on that runner, run alone | Why |
| --- | --- | --- |
| `tests/checks-mode.test.ts` | 8,700 MiB | It runs the real quick check, which starts as many steps at once as the whole machine holds (`quickCheckLanes` in `scripts/check-changed.ts`). |
| `tests/window-loads-no-core.test.ts` | 4,600 MiB | It bundles the main process's modules inside its worker. |

These two ran beside `tests/heavy-run-place.test.ts` and `src/core/core.loadSchedulerOff.integration.test.ts`,
at 3,200 and 2,700 MiB,
at the end of one branch check's part.
Together they filled the runner's memory and its swap in each of three measured runs,
and GitHub lost the runner in three real ones.
With the two on their own,
the same part left at least 4,100 MiB free and swapped nothing,
and the two of a batch's three groups that hold one of them left at least 6,000.

To measure a file,
run it on `ubuntu-24.04` from a diagnostic branch (`docs/testing.md`, "A diagnostic branch") and add up the memory of its worker and every program under it,
several times a second,
from `/proc`.
A Mac's reading does not stand in for it:
the quick check's file read 5,800 MiB there.
A file that outgrows its place first holds less at once:

- It ends each test's programs as that test ends,
  as `src/core/tasks/taskSearch.integration.test.ts` does.
- It seeds a long record with `seedOutsideCensus` (`tests/helpers/statementCheck.ts`),
  which compiles each statement once,
  as `src/core/recordReads/recordReader.integration.test.ts` does.
- It lets its memory go as it runs (`docs/test-cohorts/long-tests-close-databases.md`).

It joins the list only when what it runs is the thing it tests.
Neither a larger share nor fewer workers is the repair,
since each hides the file and crowds or slows every other one.
