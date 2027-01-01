/** A process as Windows lists it (`Win32_Process`). */
export type ProcessRow = {
  readonly pid: number;
  readonly parentPid: number;
  readonly name: string;
  readonly commandLine: string;
  /** When Windows started it, in microseconds since 1970; 0 when Windows gives no time. */
  readonly started: number;
};

const isApp = (row: ProcessRow) => row.name.toLowerCase() === "infinitary.exe";

/**
 * The process that started `row`, while it still runs. Windows keeps a
 * process's parent id after that parent exits and hands the id to processes
 * started later, so the id names the parent only when its holder started no
 * later than `row`. A window the app opens again (`app.relaunch`) is started
 * by Electron's relauncher, which exits at once, so its id is free for the
 * next Infinitary.exe to take.
 */
export function runningParent(
  row: ProcessRow,
  rows: readonly ProcessRow[],
): ProcessRow | undefined {
  const holder = rows.find((other) => other.pid === row.parentPid);
  return holder && holder.started <= row.started ? holder : undefined;
}

/**
 * Which of `pids`, each running at `seen` (`Date.now()`), still run. Windows
 * hands an ended process's number to one it starts later, so a number whose
 * holder started after `seen` names another process. A holder Windows gives
 * no start for counts as still running, so a check that waits for an end
 * never passes on it.
 */
export function stillThere(
  pids: readonly number[],
  seen: number,
  rows: readonly Pick<ProcessRow, "pid" | "started">[],
): number[] {
  return pids.filter((pid) => rows.some((row) => row.pid === pid && row.started <= seen * 1000));
}

/**
 * Each Infinitary.exe in `rows` that no running Infinitary.exe started, with
 * the name of what did, empty once that has exited.
 */
export function topApps(
  rows: readonly ProcessRow[],
): { readonly pid: number; readonly parent: string; readonly commandLine: string }[] {
  return rows.flatMap((row) => {
    if (!isApp(row)) return [];
    const parent = runningParent(row, rows);
    if (parent && isApp(parent)) return [];
    return [{ pid: row.pid, parent: parent?.name ?? "", commandLine: row.commandLine }];
  });
}
