# A `tasks` read from another computer

The home shortens a crewmate's `tasks` read and sends a computer that runs work only its words (`inf:work:read-tasks`), so a task's whole record and a search's every matching id stay at the home.
One owner shortens it on either side,
`tasksQueryRun` (`src/core/pi/taskTools.ts`):
the home runs it for each conversation through `tasksReadWords`,
and a computer whose home does not list the `read-tasks` contract change runs it itself over the whole rows of `inf:work:tasks`.
The home keeps what later pages continue, for as long as it holds the conversation: the last `KEPT_LISTS` lists read, the last timeline and the last batches and entry reads.
A page whose kept read is gone, as after the home restarts, says to read again from the first page.
A later page of any other field is read from the record as it stands,
and says the field changed when the text before it is no longer what the earlier pages gave,
or that the earlier read is no longer retained when the home gave no earlier page,
so pages of two versions are never joined.
A new parameter of the tool takes its place in `tasksReadSchema` (`src/shared/workTools.ts`); the build fails without it (`TasksReadCoverage`, `src/core/pi/taskTools.ts`).
`since` and `until` cross as moments, since a number of days and a date alone name the asking computer's clock and time zone (`reviewWindowMoments`, `src/shared/reviewWindow.ts`).
