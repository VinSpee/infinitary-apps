# A reviewed pull request on a branch of the project joins the batch

Outside issue #3698: in a batched project, a pull request the owner opened from a branch of the project joined no batch, so they merged it by hand around open batches.
Merging it through its own card now puts the approved version in line for the next batch, as a pull request from outside already did, whoever opened it.

What a crewmate that reviews such a pull request is now told, each in its one home:

- `check_change pull`'s answer says the click puts it in line, whether an approving review goes out with it and that only the captain's click sends one, that the card says it waits for its batch and that its owner can still merge it where the project lives, never to rewrite its branch, and that a task holds one place in line (`projectBranchWords`, `mergeReviews.ts`).
- The `batch-sent-back` wake, and the same step from the check watch, asks on a card who fixes a failure in its code, where an outside pull request's asks its author for changes (`BATCH_SENT_BACK_WORDS.projectBranch`).
- The step for one left out of its batch names an ordinary merge commit as the only update (`COVERED_PROJECT_BRANCH_LEFT_OUT_STEP`), as does the `batch-clash-merged` wake.
- The `kept-merge-stopped` wake, on a clash or a newer push, says the same: never rebase or force-push the branch, an ordinary merge commit as the only update, and a new review for a version its owner pushed (`projectBranchStopped`, `batchSentBackWords.ts`).
- The `approval-left-line` wake no longer calls such a pull request outside.
- The merge answer says when an approved change waits for its task's one place in line (`waitsItsTurn`).

An outside pull request's wakes and steps read as before.
The words are served only with the answer or wake they belong to, so the fixed context does not grow.
