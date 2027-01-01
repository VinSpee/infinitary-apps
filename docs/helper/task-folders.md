# Which folders under `tasks/` are a task's

A person can put a folder of their own under `tasks/` on a computer that runs work, and its name can have the shape of a task's id.
Infinitary lists, writes in and deletes only a folder it can tell it made, or one with no files in it at any depth (`isTaskFolder`, `src/core/helper/taskFolders.ts`).

What tells a folder as the app's, the first that applies:

- **Its saved state.**
  `state.json`, or `state.json.next` from a save a quit cut, in the shape every build has written.
  The state names its task, so a copy a person made of the folder under another name is not a task's.
  A state from an older build names none and counts.
- **A save this run has under way**, before its state is on disk (`PlacedTasks.has`).
- **The marker of its temporary folder**, under either of its names, in a folder made for a task that never opened.
- **The folders made with it**: `sessions/`, `card-bodies/` and `source-cards/` together, as after a power loss emptied its state.
- **An order or an event** kept before the first state.
- **Registered stops** (`stops.json`) alone, which a first mate that moved away leaves for its task.

Any other folder there is a person's:

- `PlacedTasks.list` and the roster leave it out, so its home never takes it for a task it has no record of.
- Making a task's folder or saving its state is refused there, and an applied order is not kept, since what the app wrote would make the folder read as its own at the next look.
- `PlacedTasks.remove` and the computer's removal leave it as it is (`docs/helper/what-a-removal-leaves.md`).

A deletion takes what tells the folder last, so one that something in it held back is still known at the next try.
