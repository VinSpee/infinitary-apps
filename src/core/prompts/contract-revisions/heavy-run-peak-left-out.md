# A heavy run's peak says what it leaves out

A declared heavy run that boots an iOS or iPadOS simulator measured a peak far below what the computer held for it: the simulator's `launchd_sim` and the programs it starts run in groups of their own, outside the run's process group that the line measures.
The line's credit for memory outside a run's group stops at the run's declaration, so a declaration sized from that peak alone reserves nothing for the simulator.
Adding the simulator to the figure is not reliable: a task's tie to a machine names the task rather than the run that started it, and a simulator a check creates under a name of its own has no tie at all.
So the end line and the load command's `run` help now say what the figure leaves out, and that a later declaration of the same work must cover it.
Compressed and swapped memory are named as left out only where the peak is of resident memory, since a Mac's peak counts compressed memory and a Windows computer's counts all the group committed.

Homes: the end line is `peakLine` in `src/core/axi/loadCommands.ts`, and the `run` help is that command's description in the same file; the launcher's own usage text is in `resources/axi-bin/infinitary-load-run`.
None of them is in the first mate's or a crewmate's fixed prompt, so no fixed context grows, and `node scripts/served-sentences.ts` lists no served sentence removed or altered.

## The end line

- Before: `peak memory 3994 MiB measured of 2048 MiB declared (summed resident memory of the run's processes, highest of 41 readings, one every 2 seconds)`, and on a Mac `(summed memory, graphics and compressed memory included, of the run's processes, …)`.
- After, where the peak is of resident memory: `peak memory 3994 MiB measured of 2048 MiB declared (summed resident memory of the run's own process group, highest of 41 readings, one every 2 seconds); not in this figure: programs outside that group, such as a simulator the run booted or a virtual machine or container the system started for it, and memory the system compressed or swapped out; a later declaration of the same work must cover them too`.
- After, on a Mac: `(summed memory, graphics and compressed memory included, of the run's own process group, …); not in this figure: programs outside that group, such as a simulator the run booted or a virtual machine or container the system started for it; a later declaration of the same work must cover them too`.
- On Windows, before: `peak memory 5206 MiB committed of 640 MiB declared (the most the run's processes had committed together, …)`.
- On Windows, after: `peak memory 5206 MiB committed of 640 MiB declared (the most the run's own process group had committed together, …); not in this figure: programs outside that group, such as a simulator the run booted or a virtual machine or container the system started for it; a later declaration of the same work must cover them too`.

## The `run` help

- Before: When the program ends, the wrapper's last line on standard error names the run's peak memory as the line measured it beside the declaration; a later declaration of the same work may use it.
- After: When the program ends, the wrapper's last line on standard error names the run's peak memory as the line measured it beside the declaration: the summed memory of the run's own process group, which on a Mac includes graphics and compressed memory and on Windows is what the group committed. That figure leaves out programs outside the group, such as a simulator the run boots or a virtual machine or container the system starts for it, and on Linux, memory the system compressed or swapped out, so a later declaration of the same work may start from it but must cover those too.

## The launcher's usage text

- Before: Declare the whole run’s needs. It waits in this computer’s line, then runs unchanged.
- After: Declare the whole run’s needs, including a simulator, virtual machine or container it starts. It waits in this computer’s line, then runs unchanged. Its last line names the peak memory the line measured in the run’s own process group, which leaves out such programs when the system starts them outside it.
