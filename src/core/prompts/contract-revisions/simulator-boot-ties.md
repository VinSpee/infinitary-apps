# A simulator a project's own runner booted counts as its task's

A memory warning counted a booted iOS or iPadOS simulator toward a task only when the task's registered stop named the device, its folder held one of the simulator's files, or the device's name held the task's key or code.
A project's own runner boots devices it never names to the task, so a stop that calls the runner left the simulator's memory counted as no task's.

What changed in the `resource-pressure` wake (its one home): a simulator booted from a task's shell now counts as that task's, with the programs it started (`docs/helper/simulator-boots.md`).

Altered served sentence, in the resource-pressure wake:

- Before: "Task use is attributed only to known process trees, programs working in a task's folders, and container or virtual machines, simulators and emulators one task's folder, registered stop or name ties, with the programs they started; everything else is unclaimed, resident bytes may count shared pages more than once, and missing facts are unknown."
- After: "Task use is attributed only to known process trees, programs working in a task's folders, and container or virtual machines, simulators and emulators one task's folder, registered stop, name or simulator boot ties, with the programs they started; everything else is unclaimed, resident bytes may count shared pages more than once, and missing facts are unknown."
- Mark: kept, reworded to name the fourth way a machine is tied.

The fixed context does not grow: the words ride the warning wake only.
