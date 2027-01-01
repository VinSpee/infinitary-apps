# Tests that start an installed browser

Repo rule: this is how this repository's tests and scripts run, and nothing changes for people using the app.

A Google Chrome or Microsoft Edge that a test starts opens real windows over the work of whoever uses that Mac or Windows PC.
So no test or script starts one there, whichever command runs it:
`pnpm test` whole or by file,
`pnpm test:repeats` with or without `--owed`,
Vitest started directly,
`pnpm test:watch`,
`pnpm test:probes`,
`pnpm coverage`,
the browser part of `pnpm test:phone`,
or a journey with `INFINITARY_TASK_BROWSER_ENGINE=chrome` (INF-24307).
Playwright's own Chromium and the app's built-in engine are not installed browsers, and the rule leaves them alone.

## The owner

`scripts/installed-browser.ts` alone decides.
It lets a run start one:

| Machine | Why |
| --- | --- |
| Linux | the engine's Chrome has no window there |
| a GitHub-hosted machine, Mac or Windows | nobody works on it |
| a virtual Mac that runs a check of GitHub Actions | the project's own runner Macs are disposable clones |
| a virtual Mac marked with the file `/etc/infinitary-disposable-vm` | `scripts/virtual-mac/run.sh` and `phone.sh` mark each clone they make and then delete it (`mark_disposable_vm`) |

Every other Mac and Windows PC is refused.
The kernel's own reading (`kern.hv_vmm_present`) says whether a Mac is virtual, so neither a shell's setting nor the mark's file on a real Mac lets a browser start there.
The image the clones come from carries no mark, since a person may use a clone of it.
A Windows virtual machine has no mark: only a GitHub-hosted Windows machine may start one.

A test takes the browser from `installedBrowser`,
and a script or journey asked by name for one calls `requireInstalledBrowsers`,
which stops it before anything starts.

## What a refused run shows

A refused Vitest file skips every case and prints `Skipped, not passed:` with why and where it runs; Vitest counts it as skipped.
On a check machine a refusal fails the file instead, since a check that skipped it there would read as having run it.
`pnpm test:phone` with the browser part, a journey asked for Chrome and the release card's drawing stop with the same words.
A phone gate that names no part holds the browser part too, so it stops there: name the other parts with `--part`.

`pnpm test:repeats` runs none of these files on such a computer.
It names each edited one as owed to the check machine that runs it, again once the local rounds pass, and each unedited one as the merge batch's.
Their machines are `INSTALLED_BROWSER_FILES`:

| Files | Edited | Unedited |
| --- | --- | --- |
| those of `scripts/mac-unit-tests.ts` | the request below | the merge batch's Mac unit job, which runs the whole list |
| those of `.github/windows-tests/` | the branch check's Windows job (`windows.yml`) | the same |
| `chromeRows.integration.test.ts`, on both lists | both of the above | both of the above |
| `installedBrowserPolicy.integration.test.ts` | `installed-browser-policy.yml` on the branch | the same, when its rows select it |
| the Linux ones | the branch check | the branch check |

## Chosen Mac unit files on request

Once the branch is pushed, request `verify.yml` on it with `mac_only` and the files, separated by spaces:

```json
{
  "mac_only": "true",
  "mac_unit_files": "src/main/host/chrome/chromeReach.integration.test.ts",
  "ref": "<full commit>",
  "task": "<task>",
  "reason": "<why>"
}
```

It starts the Mac unit job alone and runs each named file three rounds with no retries (`node scripts/unit-repeats.ts --mac-files "<files>" --run`).
It refuses a file `scripts/mac-unit-tests.ts` does not list, and fails a file whose every case skips there.
Any listed file can be named, edited or not, and requests that name files never cancel one another.
Name every owed file in one request: each request at a version reports under the same check name, so a later one's pass can hide an earlier one's failure.
`pnpm test:repeats` prints the inputs with the files filled in.

## The check

`tests/installed-browser.test.ts` runs the owner on every combination of what it reads,
and fails on a test or script that finds an installed browser by itself:
the app's own finders, a browser's path or command written out, Playwright's `chrome` and `msedge` channels, macOS's `open -a`,
or a task browser host whose engine nothing decides (`tests/lint/installedBrowsers.ts`).
It reads the source, so a path assembled from pieces at run time passes unseen.
A new test that starts a browser takes it from the owner and joins `INSTALLED_BROWSER_FILES`.
