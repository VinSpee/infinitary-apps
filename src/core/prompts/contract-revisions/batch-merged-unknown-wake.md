# The first mate hears a batch that merged at a version the app does not know

Outside issue #2971: a batch's pull request merged at another version than the one the app held, and the batch stayed open and stopped every later merge with nothing said.
A version the batch's branch carried now settles by itself.
A version the app never recorded cannot be settled, since nobody can tell which changes it carried, so the batch is held.

The new first mate `batch-merged-unknown` wake is this rule's one first mate home.
It goes once for each merged version.
It names the pull request, the version that merged, the version the app holds and that version's changes by task key, and says that nothing more goes to that pull request and no change is recorded as merged.
It names one way out: read on the pull request's page what went in, then `app_change` project-batch-answer try-again, which puts the changes back in line with their approvals for a new pull request.
It asks the first mate to tell the captain on one card when what went in is not what they approved.

The project's batch lines in the first mate's context say the same state in one sentence while the batch is held.
The first mate core and its tool descriptions are unchanged, so its fixed context does not grow.

No served sentence is removed or altered.
