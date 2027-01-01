# The budget of the check that a cleanup takes only the task's own copy

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/workspace/ownCopy.bounded.test.ts` | real git: every case of the rule that a cleanup takes the folder at a task's place only when it is the task's own copy, 68 cases at the home and 68 on a computer that runs work, each in four lanes at once, at the run's own priority | 90 s for each side's bounded check (32 s on a Mac with other runs beside it) |
