# A bundle brought into a partial clone

A project's folder at the home can be a partial clone, which downloads a file only when something reads it.
In one, git's own verify and fetch of a bundle can list every object the host ever sent, and read each of them: over half an hour in a project of 24 million objects.
So `takeBundle` (`src/core/workspace/bundles.ts`) takes a bundle there at the cost of what it holds:

1. Every commit the bundle leaves out is whole here, down to this repository's refs.
2. The bundle is unpacked, with git's own maintenance off: unpacking can download the older text of a changed file, and that download would start it, reading the project's whole history.
3. Everything the branch adds is walked with downloads off, and the ref moves only when nothing is missing.

What it cannot prove that way goes through git's own verify and fetch:
an object missing here,
which git accepts only when the host promised it,
a branch under `refs/heads/`,
or a computer whose git settings ask for each object's form to be checked (`fetch.fsckObjects`,
`transfer.fsckObjects`).

`bundleRef` writes every bundle without git's pack bitmap.
With one, git also leaves out a file that only an older commit holds, which the home may never have downloaded.

Each piece that arrives counts as progress for a request that waits for the branch, and the read names what it is at as that request's step (`docs/helper.md`, "The home's limit on a request").
`src/core/workspace/bundles.bounded.test.ts` holds both rules.
