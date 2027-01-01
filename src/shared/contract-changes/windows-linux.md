# A Linux for each task on a Windows PC

- A project's `runsIn` takes two more names, `wsl` and `hyperv`: each task's commands run in a Linux of its own on a Windows PC, a WSL distribution or a Hyper-V virtual machine, with the working copy inside.
- `inf:repos:configure` takes both; an older home refuses them, as it does any name it does not know.
- The last argument of `inf:computers:container-apps` and of the order `inf:computer:container-apps` may add `"windows": true` to its `"guests": true`, which adds how WSL and Hyper-V are there.
  Without it the answer names neither, and holds none of the two states only they have: `needs-access`, where Windows does not let the account use Hyper-V, and `needs-git`, where the ssh of Git for Windows that reaches Hyper-V is missing.
  An older side reads no `windows` and answers without the two, which a window shows as a computer that cannot have them.
- The home sends `windows` only to a computer with this change.
- `inf:session:open`, `inf:working-copy:prepare` and `inf:working-copy:move-in` may take the two names in `runsIn`; the home sends them only to a computer with this change, and says that an older one must be updated.
- The required programs of a placement reading may name `container-runtime.wsl` or `container-runtime.hyperv`; an older computer finds no program of that name, and answers so.
