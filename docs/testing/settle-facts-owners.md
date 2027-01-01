# What the owners of a merge card's facts select

`SettleFacts` (`src/core/orchestrator/settleCardFacts.ts`) keeps four owners behind its own methods:
`settleBatchCheck.ts` words the Batch check state and the send-backs under it,
`settleReviewState.ts` draws the Review state,
`settleProjectFiles.ts` says what a merge does to the project's own `.infinitary` files,
and `settleFollowups.ts` draws the rows filed while working on the task.
Only `settleCardFacts.ts` imports any of them, so an edit to one selects the unit tests the facts select;
a link in `scripts/unit-reach-links.ts` adds `settleFollowups.test.ts`, which reaches its rows through the whole crew.

Rule 14 of `docs/testing.md`, "Journeys on the pull request", stops one import short of them.
`HOST_CARD_PATHS` and a row of `FALLBACKS` in `scripts/affected-journeys.ts` request every journey the facts request.
`tests/unit-reach-settle-facts.test.ts` holds both.

`settleCardFacts.owners.test.ts` beside the facts pins what each owner answers, always through the methods of `SettleFacts`.
