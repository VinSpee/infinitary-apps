# Confirmed directions

Knowledge schema 8 adds three tables beside the directions in `knowledge/knowledge.sqlite`:

- `direction_confirmed` keeps the captain's yes to one revision, the time of the click that gave it, and when it was paused.
- `direction_waiting` keeps what a card asks about a direction.
- `direction_left` keeps the words they turned down, on which kind of ask, and when.

The first start on it judges the directions saved before once,
from their marks and kept cards (`docs/knowledge.md`, "Directions from before a click confirmed them").
An earlier build refuses a schema 8 collection as it refuses any newer one,
so its new agent work pauses until a build that knows the schema opens it.
