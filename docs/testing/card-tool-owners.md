# What the card tool's owners select

`emit_card` and `close_card` (`src/core/pi/cardTool.ts`) keep four owners beside them:
`cardEffects.ts` is what a card's button does, as the schemas serve it and as the tool reads it;
`emittedCard.ts` the card and the first mate's line the tool hands the host;
`mergeCardFacts.ts` the risk a merge card declares and the refusal of a saved-story card that repeats its story;
and `cardParamWords.ts` the words of a crewmate's longest parameters.
Only `cardTool.ts` imports any of them, and it exports what other modules read,
so an edit to one selects the unit tests the card tool selects.
A module that imports an owner directly, even for a type, ends that.

Rule 14 of `docs/testing.md`, "Journeys on the pull request", stops one import short of them.
A row of `FALLBACKS` in `scripts/affected-journeys.ts` requests every journey the card tool requests.
`tests/unit-reach-card-tool.test.ts` holds both.
