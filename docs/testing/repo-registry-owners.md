# What the project registry's owners select

`RepoRegistry` (`src/core/workspace/repoRegistry.ts`) keeps adding a project in `RepoSetup` (`src/core/workspace/repoSetup.ts`), behind its own `setup`, `check` and `bindFolders`.
The registry stays the only writer of a project's row, so `RepoSetup` saves one through the `insert` it is handed.
Only the registry imports `repoSetup.ts`, so an edit to it selects the unit tests the registry selects.
A second importer ends that, even one that needs only a type.

Rule 14 of `docs/testing.md`, "Journeys on the pull request", stops one import short of it.
A row of `FALLBACKS` in `scripts/affected-journeys.ts` requests the journeys it misses.
A second row does the same for what adding a project reads and the registry does not: `clone.ts`, `firstCommit.ts`, `folderArrivals.ts` and `heldReads.ts`.
`tests/unit-reach-repo-registry.test.ts` holds them all.
