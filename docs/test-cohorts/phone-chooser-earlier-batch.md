# The phone chooser's earlier batch versions

`tests/phone-chooser-earlier-batch.test.ts` reads GitHub's record of batch versions through `recordedBatchVersions` (`scripts/affected-phone.ts`), which starts `python3`.
It imports no spawning module, so the unit cohort fence refuses the reader by name, and the file is on the integration list.

| File | Depends on | Budget |
| --- | --- | --- |
| `tests/phone-chooser-earlier-batch.test.ts` | the real `python3` reader of `.github/actions/change-base`, answered by a local HTTP server on a worker thread | 5 s default (slowest of 2 cases 0.22 s on a Mac) |

The fence refuses a static import of `recordedBatchVersions` or `recordedDeletedPractice` from `scripts/affected-phone.ts` in a unit test.
Both start `python3`, while the module's other exports stay in memory, so a unit test may import those.
