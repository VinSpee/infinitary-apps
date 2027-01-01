# What selects the tests of a reviewed change's publication

`src/core/orchestrator/changePublication.test.ts` holds how a change opens:
from which branch, in which project, and as a draft where merges need a review.
`changePublication.reviewed.test.ts` holds what a passed review and an approved prerequisite let a publication do as the change's version moves.
Both drive it through `tests/helpers/prCiHarness.ts`, which more tests import than the chooser follows, and only the first imports `changePublication.ts` itself.
Rows in `scripts/unit-reach-links.ts` keep each file selected for the code its cases run:
`changePublication.ts`, `changeContext.ts` and what the two import select the reviewed file,
and so do the four files its cases reach one import further away;
the ref a task keeps for another branch (`src/core/workspace/workspaceRefs.ts`) selects the other.
`tests/unit-reach-reviewed-publication.test.ts` holds them.
