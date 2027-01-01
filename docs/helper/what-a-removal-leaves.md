# What a removal leaves

A person can keep something of their own in `worktrees/` or `tasks/` on a computer that runs work, and removing that computer (`docs/helper.md`, "Removed") leaves it.
The removal goes through both folders entry by entry, reading every working copy before anything goes, and deletes only what it can tell Infinitary made, or a folder with no files in it.
A working copy is the app's by the rule every cleanup asks (`docs/task-record.md`, "Only the task's own copy goes");
one from before copies had marks also counts while its task is recorded as open here, if it is a worktree of a clone this computer keeps.
A task's folder is told by what is in it (`docs/helper/task-folders.md`).
Everything else stays as it is: a person's worktree or clone, a folder of notes, a loose file.
Terminal names each: "Infinitary left what it cannot tell it made, in …".
It is no unmerged work (`left`, apart from `kept` in `cleanUp`'s answer), so the removal still finishes, and the agent and `left.json` go.
`repos/` and `default-workspace/` stay while a folder left there is a worktree of a clone in one of them, and `worktrees/` and `tasks/` go only once empty.
Terminal names the clones that stay so: "Infinitary kept its copies of projects in …" (`needed`).
A task's commits that never merged can be in a clone with no copy of the task's left, as when a person's folder took its place.
The removal reads each clone for them, on the task's branch and off it, and names a clone that holds some, or that cannot be read, as kept work (`kept`), with every other clone.
The note that tells a copy from another folder at its place (`docs/saved-data/own-copy-note.md`) stays beside each folder left or kept, and every such note stays when `worktrees/` cannot be listed.
The outcome of `remove --from-home` leaves out what was left, since a home from before refuses an outcome with a key it does not know.
