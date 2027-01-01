# A shell program a test holds

A test that holds a `/bin/sh` program until a file is written puts the lines of `untilReleased` (`tests/helpers/heldProgram.ts`) in its script.
The wait ends once the file is written, once the file's folder is removed, as after a failed or timed-out test, and by a count that outlasts the test's own limit, for a run that was killed.
A wait on the file alone goes on for good once its run is killed.

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `tests/helpers/heldProgram.test.ts` | one `/bin/sh` a case, held until its file is written, its folder is removed or its count runs out | 5 s default |
