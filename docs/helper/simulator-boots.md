# The task a simulator was booted from

A simulator booted from a task's shell counts as that task's machine (`docs/helper.md`, "A task's machines").
Which of the project's own scripts booted it makes no difference, nor does whether the task's registered stop names its device.

- Every task's shell on a Mac carries `SIMCTL_CHILD_INFINITARY_TASK`, the task's id (`AxiChannel.grant`).
- `simctl boot` hands each variable with the `SIMCTL_CHILD_` prefix to the simulator, and CoreSimulator writes it, without the prefix, in the device's `launchd_bootstrap.plist`, anew at each boot.
- The memory reading takes the mark back from that file (`src/core/placed/simulatorBoots.ts`).
  It takes no other name from it, since a script may hand its simulator a secret the same way.
- The boot is a tie like the other three: a simulator a second open task also ties is shared, and one whose task has closed counts as no task's.

Four boots leave no mark, so only the other facts tie such a simulator:

- `simctl bootstatus -b` without a `simctl boot` before it, which hands no variable on;
- a boot that never runs `simctl`, such as Xcode's own;
- a boot inside a protected run, which starts outside the task's shell and keeps only a few variables (`docs/secrets.md`);
- a device kept in another device set than the user's own, whose boot file the reading does not look for.
