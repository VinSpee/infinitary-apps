# A download that gives way

- `src/core/placed/loadDownload.integration.test.ts` runs the real load launcher,
  wrapper,
  native supervisor,
  task channel and command process beside a full line,
  with a stand-in relay,
  in a budget of 60 s a case.
- `src/core/placed/loadDownload.windows.integration.test.ts` runs the launcher and wrapper under Git Bash with a stand-in relay,
  in a budget of 120 s a case,
  since a hosted Windows machine can stall each program it starts.
  It runs only on Windows, in the Windows check's tests job (`.github/windows-tests/download-gives-way.yml`).
