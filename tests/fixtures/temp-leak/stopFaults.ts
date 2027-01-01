import child from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

/**
 * Required before a fixture run, it makes that run's stop of a leftover
 * program fail the way a busy Mac does, or a system that refuses the stop.
 *
 * INFINITARY_FIXTURE_LATE_PS names which of the run's ps readings never
 * answer, so each is stopped at its real time limit: 1 is the listing's, 2
 * the one just before the stop, and 3 on the ones that watch the program end.
 * INFINITARY_FIXTURE_STOP_REFUSED refuses every end request instead.
 *
 * ps is started by the programs' thread (src/core/programThread.ts), which
 * `--require` reaches and `--import` does not.
 */
const late = (process.env.INFINITARY_FIXTURE_LATE_PS ?? "").split(",").map(Number);
const { spawn } = child;
let readings = 0;
child.spawn = ((file: string, args: string[], options: child.SpawnOptions) =>
  file === "/bin/ps" && late.includes(++readings)
    ? spawn("/bin/sleep", ["60"], options)
    : spawn(file, args, options)) as typeof child.spawn;
syncBuiltinESMExports();

if (process.env.INFINITARY_FIXTURE_STOP_REFUSED) {
  const kill = process.kill.bind(process);
  process.kill = (pid, signal) => {
    if (signal === "SIGTERM") throw Object.assign(new Error("refused"), { code: "EPERM" });
    return kill(pid, signal);
  };
}
