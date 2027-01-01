# The read of one scheduled task

`tests/windows/oneTask.windows.integration.test.ts` reads one task through `runTask` (`tests/windows/windowsMachine.ts`) and runs a step under `.github/windows-person/person-step.ps1`,
both while two programs add and delete other tasks in Windows' own Task Scheduler ([Windows](../windows.md), "The checks").
It runs only on Windows, in the Windows check's tests job (`.github/windows-tests/one-task-read.yml`).
Each case's budget is 120 s.
