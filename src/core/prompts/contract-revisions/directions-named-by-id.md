# A card names a standing direction by its id

INF-17125's approved plan, part crew-name-directions.
The captain saw a merge note that quoted a whole direction over 17 lines, and other cards that named a direction and never said what it was, and asked for one form everywhere: a link, "this way we never need to render the full content as text".
The app now links a direction's id in any card's text and shows its words beside the card (`docs/knowledge.md`, "Directions a card names"), but no rule told an author to write the id or to leave the words out.

What the first mate and every crewmate are now told, in its one home, `CARD_AUTHORING` (`src/core/prompts/cardContract.ts`), right after the sentence on old and new wording:

- "A card names a standing direction by its whole d: id written as plain text, which the app links with its words, and never quotes them, except a change to its wording in that figure."

"That figure" is the `data-inf-wording` figure of the sentence before it, the one place that rule lets a card print a direction's words.
The rule speaks for every project: any project can hold standing directions.
The first mate's fixed context and a crewmate's card rules each grow by about 40 tokens.

One wake asked for a card that quotes directions, so it now says that its card is an exception.
The card is the same one as before: the captain confirms each direction's words there, so they have to read them.

Altered sentence, in the `directions-to-confirm` wake:

- Before: "Raise one card now listing each with its exact wording and project as a checkbox whose value is its d: id, none ticked, asking which are the captain's own."
- After: "Raise one card now listing each by its whole d: id, with its exact wording and project, as a checkbox whose value is that id, none ticked, asking which are the captain's own." - kept, with the id now shown beside the words.
- Added: "This card is an exception to the card rule against quoting a direction: its words are what the captain confirms."

Its home: the wake (`renderDirectionsToConfirm`, `src/core/orchestrator/noticeWakes.ts`), sent at most once ever and outside the fixed context.
