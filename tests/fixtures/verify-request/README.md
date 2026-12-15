# A request reusing signed copies on a task branch

`installer-reuse.json` is a `verify.yml` request of the signed installer check that reuses existing signed copies, as its requester dispatched it on a task branch: `inputs` is the dispatch's inputs, its `installer_reuse` the 5,058-character declaration naming 72 changed paths, which `tests/workflow-request-groups.test.ts` evaluates the workflow's concurrency group against.
On the task branch it was run [43625935815](https://github.com/infinitary-labs/infinitary-apps/actions/runs/43625935815), attempt 1, which GitHub failed two seconds after creating it, with no job and an empty check suite, while the group named the declaration whole.
The same inputs dispatched on `main` a minute later were run [43626230300](https://github.com/infinitary-labs/infinitary-apps/actions/runs/43626230300), whose group names only its own run, and it started and passed.
`installer_chip` has since left `verify.yml`, and the group never read the dispatch's `task` or `reason`.
