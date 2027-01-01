# The note of a task's own copy

Beside the folder of working copies,
`copy-notes/<task>.json` is a note of each task's copy (`markCopy`,
`src/core/workspace/copyNote.ts`):
the task,
and the number and birth time of the copy's `.git`.
It is read when the folder has no mark, or git can no longer read it, as once its project's folder is gone (`docs/task-record.md`, "Only the task's own copy goes").
The removal of the copy removes it.
A cleanup that leaves another folder there keeps it, since the note is what tells that folder from the task's copy at the next cleanup.
So does a computer's removal, for each copy it keeps and each folder it leaves.

A copy made before the note has none, and neither does a copy the computer's own service handed over to the first mate's app there: with its project gone, such a copy is left and said so.
An older build never reads the note.

## The note of a task's own clone

A task in a container has a clone in place of a worktree, and `<folder>.clone.json` beside it names the task, the project's folder and the branch (`docs/saved-data/project-runs-in.md`).
The same words are in `copy-notes/<task>.clone.json` (`src/core/workspace/taskCloneFile.ts`), since whatever clears the folder of working copies takes the first note with the clone.
The app reads the second only once the first is gone,
so that the work its container still holds is brought out or the container stays (`docs/worker-environments.md`, "The clone's folder is gone").
Both are written together, and both go as the app lets the clone go, its work saved or discarded.
A clone made before the second note gets it at the next reading of its work.
An older build never reads the second note, and leaves it behind as it removes a clone; with no container of that task left, it says nothing.
