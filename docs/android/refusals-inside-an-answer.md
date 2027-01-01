# Refusals inside an answer

A change shown at the tap (`docs/android.md`) goes back to its place when the computer refuses it, with the computer's words in the change notice.
The computer can refuse in two ways:

- The request itself fails, as a Got it, Done or Put aside does.
- The answer carries the refusal and the request succeeds: `{ refusal }` for a card's choice, and `{ ok: false, text }` for a task's Start, Continue, Done, Stop or steer.

`PhoneSessionTapChanges.shown` reads every answer for the second kind before it counts a change as taken,
and throws either kind to its caller as one error,
so a caller that clears typed words or photos after a change keeps them on a refusal.
The iPhone's `session.change` reads the same two shapes.

A choice or a note's button can be refused after a newer card list has already taken its card away, or put a new question under its id.
The ledger lets go of the press at that list, but the session keeps what puts it back until its own answer comes (`PhoneSession.saw`), so the refusal is still said.
`PhoneSession.stands` reads the newest list heard, one waiting behind a moving card included, and says whether the opening pressed is still up.
While it is, the words, notes and photos go back to that card's field.
Otherwise they go to the message box,
ahead of anything typed there and without raising the keyboard,
with the picks as text (`PhoneRefusedPress`,
`MessageDraft.takeBack`),
and never to the field of the question asked since (`docs/card-authoring.md`,
"The card's one field").
A choice waiting for Undo, tapped or thrown, whose question leaves before it is sent goes back the same way.

A press that waits for its answer instead, such as Drop task, reads it as `PhoneAnswer` and says the words itself.
A task's row that asks the computer to show its card opens the task's record when the computer refuses.
