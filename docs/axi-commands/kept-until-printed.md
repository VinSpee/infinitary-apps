# A kept answer stays until a command printed it

A command put by at its shell's limit leaves its answer for the task's next command of that tool ([a shell's limit](../axi-commands.md#a-shells-limit)).
That answer goes only once the shell of a command that read it back has it (`KeptAnswers`, `src/core/axi/keptAnswers.ts`),
so work whose answer could be read back is never started a second time because one command went away:

- A command that waits behind it answers `BUSY` 750 milliseconds before its own minute ends, also in a shell with no limit, and the answer stays.
- A command whose process is stopped, or whose shell goes, before it printed the answer leaves it for the next one.
- A command that comes while another is printing the answer waits for that to end: it then reads the answer back itself, or runs when the other one printed it.

The rule is one for every tool whose commands are put by, file copies and the app's own tools included.
An answer a command was still waiting for itself was never kept: it goes with that command's shell.
