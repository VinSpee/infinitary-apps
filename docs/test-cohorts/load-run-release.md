# The budget of the check on a declared run's release

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `tests/load-run-release.test.ts` | the journeys' declared run (`tests/e2e/scenarios/loadRun.ts`) in bash and Node, its release written just after its first look while Node's one pool thread is busy | 5 s default |
