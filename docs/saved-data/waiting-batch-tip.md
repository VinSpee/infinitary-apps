# The waiting batch's tip

A project's clone at home keeps the tip of its waiting batch as JSON in the blob `refs/infinitary/practice/tip` names (`keepTip`, `src/core/batches/tip.ts`;
`docs/forge.md`,
"The waiting batch's tip"):
the version it stands on,
and each change on it with its commit and what it was tried as.
`refs/infinitary/practice/head` keeps those commits from git's cleanup,
and `refs/infinitary/practice/writing` those of a tip still being made.
It is derived from the line and may be deleted at any time:
a missing one,
one this build's schema or git cannot read,
and one an older or newer build wrote in another shape each make the app try the line's changes again.
What it was tried as is compared as text,
so a build that reads more of a change tries it once more.
A build from before the tip never reads these refs.

A project's `repos.batch_json` names each version `refs/infinitary/practice/head` showed (`BatchRecord.shownVersions`):
the one it shows now, marked `shown`, for as long as it does,
and each earlier one for 14 days after another took its place,
with the changes it carried for the newest 20 tips and none for an older one,
and the same for as many versions a crewmate was told, for 14 days after its task closed.
`Batches.save` is its one writer,
and a project whose record holds nothing else keeps its `batch_json` until the last of them ran out and the record is saved again.
Deleting the refs deletes none of these names,
which a change already built on such a version still needs.
A record saved by an earlier build has none:
the tip that build kept is named when this one first reads it,
and a change built on any other version it showed is read as before.
An older build's schema strips the field on read,
and its next save of the record drops it.
No database migration or saved-data format revision is needed.
