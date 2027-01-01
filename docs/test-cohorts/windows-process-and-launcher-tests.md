# The Windows process reading and launcher tests

`src/core/placed/windowsProcesses.integration.test.ts` reads Windows' own process table,
connection table,
working folders and jobs with real Node programs,
a Git Bash and a Pi shell through the real job manager,
a Vite build of a stand-in app,
and the real launcher and crew commands under Git Bash and PowerShell.
It runs only on Windows, in the Windows check's tests job (`.github/workflows/windows.yml`), and its budget is 60 s per case.

`src/core/axi/windowsLauncher.integration.test.ts` runs the crew commands' `.cmd` launcher scripts and the crew shell in bash with seeded Windows command lines.
It runs on every system, and on Windows in Git Bash in the Windows check's tests job; its budget is 15 s per case.

`src/core/claude/claudeCrewShell.integration.test.ts` starts the crew shell the way Claude's client does, with its input open.
Its input cases run on every system, and on Windows in Git Bash in the Windows check's tests job; its search path cases need a zsh or bash in the system's folders, so they skip on Windows.
On Windows its input cases first start Git Bash and the programs they run once, in a `beforeAll`, without the crew shell:
a hosted Windows machine reads those programs from its system disk the first time, in about 330 small reads one after another,
which took 1.2 to 2.4 s on a quiet disk and up to 54 s beside other programs' writes, against 0.2 to 1.2 s once they were read.
Each case then keeps the 5 s default for the crew shell itself.
