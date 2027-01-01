# The budgets of the checks on a working copy's Git hooks

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/workspace/copyHooks.integration.test.ts` | real git and the real pnpm this checkout pins, installing a made-up project with no network, at the run's own priority | 60 s |
| `src/core/workspace/copyHooks.bounded.test.ts` | real git for every pair of a project's folder and a working copy, at the run's own priority | 60 s |
