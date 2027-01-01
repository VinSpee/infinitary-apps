# The checks of started work after a takeover

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/orchestrator/unpushedHold.bounded.test.ts` | real git: sixteen working copies, every case of what became of a task's folder, its crewmate's later commits and the pushed version, two looks each, at the run's own priority | 60 s |
| `src/core/homeMove/startedWork.bounded.test.ts` | real git: one takeover that brings back 88 started tasks, every case of where each was pushed, what was not, what stands at its folder (nothing, another folder, the task's own, or its own behind the pushed version) and whether its project was cloned, at the run's own priority | 120 s |
| `src/core/standby/takeOverStartedWork.integration.test.ts` | real git: seven takeovers from kept copies, each cloning its projects again and bringing back one or two started tasks, three of them in a row, the last back on the first computer, at the run's own priority | 30 s |
| `src/core/orchestrator/unpushedUnwatched.integration.test.ts` | real git: four times a task working copy and a bare origin it pushes to, its commits read past what it pushed, at the run's own priority | 15 s |
