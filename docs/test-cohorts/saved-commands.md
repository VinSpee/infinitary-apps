# The budget of the saved-command runner's checks

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/jobs/boundedCommand.integration.test.ts` | the system shell runs 420 short commands twice, given whole and through the runner for a saved command | 60 s for that case (Mac 6.5 s) |
