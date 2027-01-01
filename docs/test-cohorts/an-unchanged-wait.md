# The budget of the check that an unchanged wait saves no row

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/orchestrator/starts.unchangedWait.test.ts` | real git in a scratch project for a task that waits an hour, looked at each minute on a fake clock, at the run's own priority | 20 s (Mac slowest case 3.3 s) |
