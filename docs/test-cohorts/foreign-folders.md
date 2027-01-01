# The budget of the checks that only the app's own folders go

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/helper/foreignFolders.bounded.test.ts` | real files and real git: 18 kinds of folder under `tasks/`, 8 at a task's start and 27 among a computer's working copies, twice, and a task's commits in 18 cases | 60 s for each test |
| `src/core/placed/foreignFolders.integration.test.ts` | two sides over their real connection, and real git | 60 s |
