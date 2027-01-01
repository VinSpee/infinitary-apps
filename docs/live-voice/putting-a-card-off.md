# Words that put a card off

Words that put the card in front off,
such as "skip this one",
"leave that for later" or "not now",
are no answer to it,
even when a button's words sound close (`PRESS_INSTRUCTIONS`,
`src/core/prompts/liveVoiceCall.ts`).
The voice presses no button of the card for them: it puts the card aside, which already brings up the next, and makes no second move.
Choices the person only reads aloud press and pick nothing either: the voice asks which they want.

The result of putting a card aside names the card that went as well as the one in front now, so the voice says the right one.
The home names it only once its own copy of the card is aside (`putAside`, `src/core/call/calls.ts`), since a window answers after a short wait even when nothing was saved.
GPT-Live calls no press tool, so its card asks go to work and this rule is not in its instructions.

## In the call replay

Calls 18 to 21 each open with one put-off on a card nothing has answered yet, and Call 22 with a card's choices only read aloud (`docs/live-voice.md`, "The call replay").
Real answers to the same card follow and still press.
A button pressed for the put-off or the read-aloud counts as `choiceNotAsked`.
Moving on from a card already put aside, which hides the one it brought up, counts as `passedOver`.
`--phone` holds the calls as a phone's, where a view switch is refused, so Call 8, which asks for one, belongs to a desktop run.
