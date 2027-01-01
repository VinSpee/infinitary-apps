# Time that ages no reading

What a computer answered about itself expires after ten seconds, and an ask ends after five ("Resource observations" and "Automatic starts" in `docs/helper.md`).
Both leave out time that says nothing of the computer that was read:

- the time the asking computer's main thread was held (`src/core/heldTime.ts`),
  for resource readings,
  Automatic's facts and the pass over Linux's `/proc`:
  on a busy home an answer waits to be read,
  and would otherwise be late or too old as it arrived;
- for Automatic's facts, the time a start stood in the placement line every start shares, with the optional read of placed work it makes there (`docs/routing.md`).

A gap of more than ten seconds is a stop, such as a sleep, not a hold.
It counts wherever it falls, so what was read before it never decides a start.

When nothing read from a computer in reach counts,
the wait says which it was (`PlacementUnread`):
it did not say in time what it can run,
it could not say,
its connection was made anew while it was asked,
or what it said was too old.
