import { spawn } from "node:child_process";
import { join } from "node:path";
import { hostEnv } from "../hostEnv";

/**
 * Kill a detached shell and every program in its group, or on Windows its
 * tree, for a shell that leads no Windows job; `killGroup` ends one that
 * does. It stands apart from `jobManager.ts` so that running one command
 * loads neither the jobs nor the Windows calls they need.
 */
export function killTree(
  job: { child: ReturnType<typeof spawn>; windows: boolean },
  signal: NodeJS.Signals,
): void {
  const pid = job.child.pid;
  if (!pid) return;
  if (job.windows) {
    // taskkill names the tree by its root's number, which Windows may give
    // another program once the shell has exited.
    if (job.child.exitCode !== null || job.child.signalCode !== null) return;
    // Windows' own taskkill ends the job and every program under it, by
    // force, as Pi's bash does; nothing there takes a gentler signal.
    const root = process.env.SystemRoot ?? "C:\\Windows";
    const kill = spawn(join(root, "System32", "taskkill.exe"), ["/F", "/T", "/PID", String(pid)], {
      env: hostEnv(),
      stdio: "ignore",
      windowsHide: true,
    });
    kill.once("error", () => job.child.kill(signal));
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    job.child.kill(signal);
  }
}
