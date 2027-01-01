# The clickable rows' browser tests

Both click the rows of `tests/helpers/clickableRowsSite.ts` by the refs the task browser gives them.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/main/host/chrome/chromeRows.integration.test.ts` | the installed Google Chrome and Microsoft Edge, each in a scratch profile against a local site and the real connection guard; a browser that is not installed is left out, except Edge on Windows, which ships with it, and so is Edge on Linux where its sandbox helper lacks its package's mode, as on GitHub's Ubuntu image (a probe; the Windows check's tests job runs it too, and `installed-browser-policy.yml` repairs that helper and runs it with both browsers) | 60 s |
| `src/main/host/taskBrowserRows.windows.integration.test.ts` | the task browser's core and host bundled with esbuild and run in a real Electron; it runs only on Windows, in the Windows check's tests job (`.github/workflows/windows.yml`) | 120 s |
