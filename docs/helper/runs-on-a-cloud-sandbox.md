# Runs on names a cloud sandbox

`cloud` in a project's `repos.runs_on`, or in a task's `runs_on_ask`, names a cloud sandbox:
the task's commands run in a machine at a provider while its conversation stays on the first mate's computer,
which keeps the provider's key ([Worker environments](../worker-environments.md#cloud-sandboxes)).

## When Automatic picks it

Automatic lists a cloud sandbox as one more place while the `computer` decision use is on and a connected account could take the task (`src/core/placed/cloudOffer.ts`):
its Use on serves the project, it is not paused, its key works and its month has room.
A project it lacks only the person's yes for is asked about, as below.
Whether an account has room is read once more, by the start itself, just before a machine is made.
A chat model asked with a sandbox listed answers `cc22`, which adds whether a fresh Linux machine can do the whole task,
and two answers on what the directions say, last, and after one computer, each also open to a computer.

- **Only a standing direction sends work there.**
  The sandbox is chosen when a direction says so for this kind of work, and the decision model answered that the whole task can be done on a fresh Linux machine.
  A busy computer alone never sends a task there, and a sandbox never wins on its free room.
  A direction that uses it last, or only while one computer is busy, holds for it as it does for a computer.
- **What rules it out.**
  A system or chip the task or its project declared that is not Linux on x64,
  any tool declared besides git,
  a model that does not work in one, or none known before the start, as when the first mate's computer would use its own default,
  an operation,
  a task built on another task,
  and a computer that serves a better model for the task.
  A system the task only inherited from the first mate's computer does not count.
  The pick never changes the task's model.
- **The start keeps the choice.**
  The commitment names `cloud` as its place (`placement.snapshot.computerId`) and quotes the direction, so Details' Computer choice row does too.
  It keeps the computers the sandbox was compared with as well, for Compared computers at start.
  The task's conversation runs on the first mate's computer, which is the computer its record is bound to (`placementDevice`).
- **It never waits for one.**
  A task Automatic sent there that no account can take when it starts, or whose model does not work there, goes back to comparing the computers and starts on one (`CloudHolds.freed`).
  Only a task the captain, a parent or the project named for a sandbox waits.
- **The yes comes first.**
  Where the project's yes is all that is missing, the task starts on a computer and the card that asks for the yes quotes the direction and names the task (`CloudHolds.wants`).
  **Run on a computer** stops Automatic asking about that project until another direction sends its work there.

## A named sandbox

A project saved with Cloud sandbox in Runs in reads as this one,
and a window or phone from before is still shown it in Runs in (`src/shared/contract-changes/runs-on-cloud.md`).

A task whose Runs on names a cloud sandbox that cannot take it now waits as one whose computer is out of reach does,
says why,
and never runs on a computer instead.

A review follows its builder there.
It can be put on this computer alone (`this-mac`),
because its builder's work comes home here and to no other computer.

**Run on a computer** on the card that asks for a project's yes sends a review to this computer,
and any other task where its project's Runs on says,
or to Automatic where that is the cloud and another computer runs work (`CloudHolds.runOnComputer`).

A started task leaves its sandbox only by a move to the first mate's computer ([Off a cloud sandbox](off-a-cloud-sandbox.md)).
A sandbox the captain, a parent or the project named is left only on the captain's yes.
