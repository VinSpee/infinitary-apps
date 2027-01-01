# Tests of where a merge card counts a change's lines from

Every file here chains real git at the run's own priority.
`src/core/orchestrator/ownChangeLines.bounded.test.ts` is the bounded check.
It reads eighteen commit histories on this computer and through another one's working copy, with both ends of the order between them real (`tests/helpers/copiesThere.ts`).
Sixteen meet 120 pairs of states of the two versions under a change;
the two where the default branch already holds the first version meet the eleven states of the second.
It reads the eleven or ten pairs that share a first state side by side, since each waits on git alone.
Its budget is 60 s (Mac fastest 11.4 s for the slowest history, on a loaded host).
`src/core/orchestrator/ownChangeLines.test.ts` holds a change built on another task's approved version,
the same change once the default branch holds that work and moved on from it,
what an older computer is asked,
and a pushed version counted once as its checks are first read.
Its budget is 10 s (Mac slowest case 1.2 s).
`src/core/workspace/ancestry.bounded.test.ts` is the bounded check of which recorded version a change is measured from (`nearestAncestor`).
It writes every history of four commits into one folder and asks 840 times, eight at a time,
and 336 times more, in every order of all three versions, beside one whose own history lacks a commit.
Its budget is 60 s (Mac 17 s for its one case, on a loaded host).
`src/core/workspace/changeLines.test.ts` also counts the git processes a count among 40 recorded batch versions starts.
Its budget for that case is 15 s.
`src/core/orchestrator/lineReadings.test.ts` draws the cards of twelve changes three times and looks at the git processes their counts start:
how many at once,
which twice,
and how many while nothing moved.
Its budget is 15 s (Mac 1.9 s for its one case, on a loaded host).
`src/core/workspace/keptReadings.bounded.test.ts` is the bounded check that a count kept from before is the one counted anew.
It reads 36 states of one change, each after every other and before and after a version of it arrives, beside a service that kept nothing,
then strikes each git of a reading in turn, in nine copies side by side, and reads again.
Its budget is 60 s (Mac 6 s and 15 s for its two cases on git, on a loaded host).
`src/core/orchestrator/lineReadings.bounded.test.ts` is a unit test: it runs every order of six steps on stand-in gits.
