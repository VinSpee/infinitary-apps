# The budget of the check on a batch pass's priority

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/batches/passPriority.git.test.ts` | real git against a bare host: a batch formed, a first try of the next change, four practice runs with and without a due batch, two combines and three pushes, at the run's own priority | 30 s per test |
