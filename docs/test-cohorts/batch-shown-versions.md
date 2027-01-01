# The budget of the check on a change built on a version of the waiting batch

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/batches/practice.shownTip.bounded.test.ts` | real git against a bare host: a change built on each kind of tip the clone showed, against what the changes beside it did since, merging included, what the record says of that version, and a restart, at the run's own priority | 60 s per test (Mac slowest 10 s on a loaded host) |
