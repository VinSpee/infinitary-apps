# Linux source timing fixture

`linux-report.json` projects the retained `source-results.json` from run [41039506055](https://github.com/infinitary-labs/infinitary/actions/runs/41039506055), artifact `12970966303`, job `124008527604` (`source-desktop-Linux-source-desktop`).
INF-1944 retained that report in `own-playwright-json.zip`; its artifact inspection recorded the result digest `f234cfa8d97cd7d054acc359e2d91c7f996f6ae29c9b0ce7543484c2056e896f`.
The projection preserves the complete selected suites, test outcomes, actual/configured worker counts, attempt start times and durations, and aggregate statistics.
It removes environment metadata, report configuration unrelated to workers, logs, attachments, steps and error payloads.
The original observation passed 25 tests and skipped five on Linux with one actual worker.
The test context's setup and observation boundaries are explicit inputs for arithmetic checks, not measurements attributed to that historical job.
Failure and missing-data cases remove or interrupt these captured observations rather than inventing substitute execution times.

`compact-desktop.json` and `compact-parallel.json` are the unchanged compact reports published by INF-1991's passing Linux proof, run [41109431383](https://github.com/infinitary-labs/infinitary/actions/runs/41109431383), attempt 1.
The artifacts are `13004133546` and `13005006114`; their original archives remain in INF-1991's evidence folder.
The completed jobs are `124247706478` (desktop, 19:07:41–19:11:34 UTC) and `124247706691` (parallel, 19:07:33–19:12:15 UTC).
Their API head revision is the pull-request head, while the reports identify the actual merge checkout; reader tests explicitly supply that checkout as the trusted job revision to exercise the same-revision default-branch path.
These fixtures preserve all report fields and measured values; negative cases change provenance or remove captured readings, never invent replacement runtimes.

`unfetched-overflow-parallel.json` is the unchanged report inside artifact `13811902893` (`journey-timing-Linux-overflow-0-parallel-1`, archive digest `sha256:869c35a860e43086b892125e4242c7cc2ec12b23a5635a3c939ad0ae5fdec50f`) of main's journeys run [42921411028](https://github.com/infinitary-labs/infinitary/actions/runs/42921411028), attempt 1, reformatted only; the archived file's digest is `52a53e5baa0c874b71bf1f46c5423056f0f5e34eb9e46c8879aa19404533bf4f`.
INF-3622: the PC's runners later could not fetch that archive, and every proof request's chooser failed downloading it.
`unfetched-main-run.json` projects GitHub's answers for the same run: its entry in the run list, its artifact list and its attempt's job list, keeping the fields the chooser and the timing reader read and dropping URLs and runner names.
The overflow job `130197735864` (23:15:05–23:17:47 UTC) is the report's job; its timing steps cover the report's start and observation times.

`hosted-batch-run.json` is GitHub's record of the passing batch run [47123185073](https://github.com/infinitary-labs/infinitary-apps/actions/runs/47123185073), attempt 1, which ran every journey on hosted Ubuntu in nine groups.
`reports` holds the nine compact reports by artifact name, projected to the fields the timing reader reads (dropping `requestedFiles`, `stats`, `timing`, `testStepStartedAt`, `testStepOutcome` and `reportState`), and `artifacts` their entries in the run's artifact list.
`jobs` projects the nine journey jobs of the attempt's job list to the fields the timing reader reads, keeping only the two timing steps of each.
`runs` holds two entries of the batch workflow's run list from the same hour: an outside contributor's pull request, its owner renamed `contributor`, and the passing run.
`hosted-request.json` lists the 177 journeys journey request run [47068477973](https://github.com/infinitary-labs/infinitary-apps/actions/runs/47068477973) named, read from its `journey-placement` artifact; its serial part ran 49 minutes beside four parallel parts of 9 to 11.

`wide-branch-check.json` holds the times behind branch check run [53042515234](https://github.com/infinitary-labs/infinitary/actions/runs/53042515234), whose chooser could not read the newest passing batch's jobs and placed 603 journeys, 117 of them edited, in five parts.
`batch` is each journey's hosted time in milliseconds in that batch, run [53011739068](https://github.com/infinitary-labs/infinitary/actions/runs/53011739068), for all 706 journeys, summed from the compact reports its groups kept.
`verify` is each journey's Mac time in milliseconds in verify run [51196063016](https://github.com/infinitary-labs/infinitary/actions/runs/51196063016), which the chooser read, for the 577 journeys it had run that the batch also holds.
`edited` lists the journeys the change edited and `unrequested` the 103 journeys of the batch it did not select.
