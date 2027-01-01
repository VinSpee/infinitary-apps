# Runs in: WSL and Hyper-V on a Windows PC

The captain's approved plan for crewmates in containers, virtual machines and cloud sandboxes names Hyper-V, and WSL beside it.
A Windows PC had neither: its folders have no path in Linux, so no container there could share a task's copy.

What the first mate is now told:

- `app_change` project-settings' line names two more values of `runsIn`, `wsl` and `hyperv`: each task that starts from then on gets a Linux of its own on a Windows PC, with its working copy inside, and only a Windows PC runs one.
  No Claude crewmate works in either, since its own file tools reach only the computer's files.

What a crewmate on a Windows PC whose commands run in one is now told:

- The session's own instructions say that `C:\Users\x` is `/c/Users/x` inside, and that both name the same file in the app's own commands and file tools.
  A crewmate anywhere else reads what it did before.

Home: the first in the project-settings line alone, which is read through `app_state`; the second in `WINDOWS_PATHS`, which `filesInside()` adds to the session's instructions on a Windows computer alone, for a crewmate whose copy is inside.
The fixed context does not grow.
