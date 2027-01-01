# Whether a standing direction has the person's yes

A direction's row gains optional `confirmed` (where and when the person clicked its exact words and reach), `paused` (when the first mate paused that yes) and `waiting` (the change, or first yes, a card asks the person for).
Each revision in a direction's history gains optional `confirmed` and `was`, the words it replaced.
`inf:knowledge:direction:set` takes the operations `pause`, `resume` and `confirm`, and its answer gains optional facts about what was saved and what waits.
The answer's `op` names a new operation only to a side that asked for it, so an older side never reads one.
An older window ignores the new fields and shows a direction as before.
An older window shows the app's card about a direction with Not now alone, so its press saves nothing.
