# Tasks in a container

`src/core/workspace/taskClone.integration.test.ts` has a budget of 15 s.
It runs real git over throwaway projects and the clones of their tasks, many git processes a case, at the run's own priority; the slowest case took 2.6 s on a busy Mac.

`src/core/environments/taskEnvironments.integration.test.ts` keeps the default 5 s.
It runs the real container scripts and relay over a stand-in runtime whose containers are shells of the computer, and real git through loopback; the slowest case took 0.5 s on a Mac.

`src/core/secrets/insideRecipient.integration.test.ts` has a budget of 15 s.
It binds and starts protected runs in an environment whose commands are shells of the computer, about 20 short programs a case.

`src/core/secrets/cloudRuns.test.ts` has a budget of 30 s.
It drives the Secrets owners over the real task environments and a stand-in cloud driver, about 60 short `/bin/sh` programs a case.

`tests/worker-environments/execNames.integration.test.ts` keeps the runner's 5 s.
It starts the container driver's exec script over a stand-in runtime, about 15 short programs a case.

`tests/worker-environments/cloudExecFace.integration.test.ts` keeps the runner's 5 s.
It starts the cloud driver's exec script once or twice a case, about 25 short programs each time.

`src/core/environments/copyInside.integration.test.ts` has a budget of 60 s.
It works in copies inside stand-in containers with real git; its longest case takes 36 tasks, four at a time, through a clone's folder that is gone, in about 40 s on a busy Mac, and has 180 s.

`src/core/environments/cloudTask.integration.test.ts` has a budget of 60 s.
It takes a task through a cloud machine's life with the real driver, gate and git over a stand-in for E2B's requests, some hundred processes a case.

`tests/worker-environments/launchWords.integration.test.ts` has a budget of 60 s.
It gives 60 command lines to a real shell, 40 addresses to real git and 20 commands to the script that stands in for bash, about 160 short programs in all.

`tests/worker-environments/refusedCalls.integration.test.ts` keeps the runner's 5 s.
It makes 11 calls on Linux, each from a short program of its own.

`tests/worker-environments/wslBusy.integration.test.ts` has a budget of 30 s.
It runs the WSL runtime over a stand-in `wsl.exe` that is a shell script, about 40 short programs in all.

`src/core/homeMove/joinedContainers.integration.test.ts` has a budget of 15 s.
It lays out a work service's folder with real git and hands it over; its one case took 0.6 s on a Mac.

`src/core/orchestrator/crewBrief.contained.integration.test.ts` keeps the default 5 s.
It starts a task over a stand-in session and container, with real git for its project and its clone; its one case took 0.3 s on a Mac.

`src/core/environments/windowsLinux.integration.test.ts` has a budget of 60 s a case and 8 minutes for its first opening.
It skips everywhere but on a Windows computer that names its runtime in `INFINITARY_WINDOWS_RUNTIME`.
There the opening unpacks the default image, which its workflow downloads beforehand since a test run is closed to the network.
Each case starts commands through the real runtime and Git Bash.
