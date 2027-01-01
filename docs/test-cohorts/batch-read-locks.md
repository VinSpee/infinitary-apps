# The budget of the check on a batch read's locks

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/batches/fetchInto.bounded.test.ts` | real git against a bare host: eleven batch reads, each on a fresh copy of the project with every ref locked, by a current git and by one that cannot name what it fetched, and one read against 14 states of a ref and its lock, at the run's own priority | 60 s per test |
