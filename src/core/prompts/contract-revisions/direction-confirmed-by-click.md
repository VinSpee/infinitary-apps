# A standing direction is a yes only after a click

INF-22659's approved plan, part `standing-yes`; the captain picked "Only your click on a card showing its exact words" and "Changes to a direction you confirmed: its words, reach or end".
A direction counted as the captain's yes once a place their words were heard was cited, and it was changed or retired with no card.
Now a direction is their yes only once they clicked its exact words and reach, and changing a confirmed one waits for that click.

What the first mate is now told:

- The `direction` line of `app_change`: a direction is the captain's yes only once they clicked a card showing its exact words and reach, and the app builds that card.
  `from` says where they asked for the rule, saves it as guidance and puts the card up; with no `from` no card asks.
  Revising or retiring a confirmed direction saves nothing until they click; `pause` ends the yes at once and only their click resumes it.
  Its answer says what was saved, what waits and on which card.
- The `directions` block and its table: each row carries `confirmed` - true, false or paused - and `waiting` when a card asks about it; `heard` only says where words about it were said, and guidance never overrules a confirmed direction.
- The `directions` guide: the app builds the confirm card, so the first mate never writes its own; retiring one goes through `app_change`, whose card is the captain's choice.
- The shared card authoring text: the app builds the card for a direction's own change, and another card may offer words as a standing direction in one wording figure naming its reach (`data-inf-reach`) and the choice that accepts it (`data-inf-accept`).
- The fleet's work rule: no standing direction lifts the rule on terminals and administrator prompts.
- The override, merge at start, kept write, validation and correction words name a confirmed direction where they named a heard one, and a correction offer is kept by its click alone, never by words written on it.
- The `directions-to-confirm` wake is no longer sent: the app asks about earlier directions itself, on one card.

Homes: how a direction is saved and what its citation does are the `direction` line's; what a served row means is the `directions` block's; who builds the card is the `directions` guide's; the figure's marks are the card authoring text's; the administrator exception is the fleet's work rule's.
A crewmate is told the same through its served directions, the card authoring text and the refusals, which name a confirmed direction.
The host reads none of the captain's words: it compares the saved words and reach with the ones on the card they clicked.


Served sentences removed or altered:

| Before | Mark |
| --- | --- |
| "A heard direction is a yes wherever a crewmate reads it." | dropped: only a click on the exact words and reach is a yes |
| "on your own judgment of what they want, whatever began the turn: their words, their choice on any card, a click" | kept up to "whatever began the turn"; the list of sources is dropped, since none of them is a yes |
| "from cites where the captain's own words for this change were heard ..., and refuses a citation it cannot find, saving nothing." | kept: the host still checks and refuses; the rule is now saved as guidance and gets its card |
| "Leave from out to save on your judgment alone ..." | kept in fewer words: "Without from it is guidance no card asks about." |
| "widening to everywhere needs from, the captain's own words or click" | kept for an unconfirmed direction; a confirmed one waits for the click |
| "On new facts offer Retire/Keep with evidence for expired or fully built-in directions; Keep stands." | kept: the first mate says why and asks through `app_change`, whose card is the choice; a kept one stands |
| "On recover, latestWrittenSource.sourceId from inspect, when the captain's words explicitly keep the offered instruction." | dropped with its field: words written on an offer no longer keep it |
| The override, merge at start, kept write, validation and careful-change sentences that name a heard direction | kept, naming a confirmed one; an override also ends when its direction is paused |
| "never open a terminal or raise an administrator prompt from a crew shell" | kept, with "whatever a standing direction says" added |

Cost: about 120 tokens on each fixed context, the card authoring text's two new sentences and the administrator clause; both stay under their budgets.
