# What the core dispatcher's owners select

`createCoreDispatcher` (`src/core/dispatcher.ts`) checks each request, decides who may ask it and hands it to its owner.
Six of those owners are imported by the dispatcher alone, or by it and each other for a type:
`repoHandlers.ts`, `modelHandlers.ts`, `deviceSignInHandlers.ts`, `signInPrompts.ts`, `retentionHandlers.ts` and `presenceHandlers.ts` in `src/core/dispatcher/`,
so an edit to one selects the unit tests the dispatcher selects.
An owner a module outside these imports too, even for a type, no longer inherits them.

Twelve journeys reach the dispatcher by import but not these owners: those that start work through `tests/helpers/placedHome.ts` or `tests/e2e/runWork.ts`,
and those that import the home's connection or its project setup.
A row of `FALLBACKS` in `scripts/affected-journeys.ts` requests them.
`tests/unit-reach-dispatcher.test.ts` holds both.

`src/core/dispatcher.owners.test.ts` pins what no whole-core test asks of these owners, always through `dispatch`.
