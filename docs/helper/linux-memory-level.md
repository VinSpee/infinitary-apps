# A Linux computer's memory level

macOS reports how short of memory a Mac is; Linux's kernel reports no such level.
So a Linux computer works one out for each resource reading, in the same field (`memoryPressure`, `linuxMemoryPressure` in `src/core/placed/linuxPressure.ts`),
and the memory warning and the heavy-run line's hold read it as they read a Mac's ([heavy-runs.md](../heavy-runs.md), "Capacity and pressure").

- **Short or not.**
  `MemAvailable` alone decides.
  The level is above normal while it is below the margin placement and admission keep back, the greater of 512 MiB or 10 percent of installed memory,
  or below 2 GiB where that margin is more.
  So a level above normal never holds back a start or a run beside others that had room;
  what it adds is the warning, and a hold on the first run of an empty line.
- **How bad.**
  It is critical below half of that,
  or once no task could go on for want of memory in 10 percent of the last ten seconds (`full avg10` in `/proc/pressure/memory`).
  Stalls never make a computer with room short, since a task held at the crew's own memory ceiling stalls too.
- **What is missing.**
  A kernel without pressure accounting works out the level from `MemAvailable` alone.

`INFINITARY_MEMORY_PRESSURE` stands in this level too, outside a packaged build.
`src/core/placed/linuxPressure.bounded.test.ts` checks the rule at every MiB up to past the margin.
