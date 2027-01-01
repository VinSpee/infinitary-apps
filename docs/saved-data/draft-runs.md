# The runs a pull request version had as a draft

`userData/forges/draft-runs.json` keeps which workflow runs each GitHub pull request version had while it was a draft,
and,
once it is marked ready,
when that was and which workflows ready starts (`DraftRuns`,
`src/core/forge/draftRuns.ts`;
`docs/forge.md`,
"Checks that start on ready"):
one JSON object from `<host>/repos/<owner>/<name>#<number> <version>` to that entry,
the 1,000 latest versions, 0600.
An entry that does not parse counts as none.
Without the file, a pull request already marked ready is read by the runs it has, so deleting it while a merge waits lets that merge go before ready's runs appear.
An older build never reads it.
The database holds nothing of it,
so no migration or saved-data format revision is needed.
