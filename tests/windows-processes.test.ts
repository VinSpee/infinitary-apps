import { describe, expect, it } from "vitest";
import { type ProcessRow, stillThere, topApps } from "./windows/windowsProcesses.ts";

const exe = "C:\\Users\\runner\\AppData\\Local\\Programs\\infinitary\\Infinitary.exe";
const at = (iso: string, micros: number) => Date.parse(iso) * 1000 + micros;

// The alpha's Windows check (release.yml run 47080644448) failed with the
// reopened window on screen but missing from the top apps: the window's
// relauncher had exited, and the command Task Scheduler started next gave the
// relauncher's id to one of its own children. 7328 is the window and 7684 the
// command, whose start is its birth record's; the other ids are stand-ins.
const afterOpenHere: ProcessRow[] = [
  {
    pid: 1236,
    parentPid: 760,
    name: "svchost.exe",
    commandLine: "C:\\WINDOWS\\system32\\svchost.exe -k netsvcs -p -s Schedule",
    started: at("2026-12-03T10:03:58.000Z", 412_877),
  },
  {
    pid: 7328,
    parentPid: 6412,
    name: "Infinitary.exe",
    commandLine: `"${exe}"`,
    started: at("2026-12-03T10:14:17.000Z", 903_114),
  },
  {
    pid: 5124,
    parentPid: 7328,
    name: "Infinitary.exe",
    commandLine: `"${exe}" --type=renderer --user-data-dir="C:\\Users\\runner\\AppData\\Roaming\\infinitary" --app-user-model-id=com.getinfinitary.infinitary`,
    started: at("2026-12-03T10:14:18.000Z", 244_506),
  },
  {
    pid: 7684,
    parentPid: 1236,
    name: "Infinitary.exe",
    commandLine: `"${exe}" run --agent com.getinfinitary.infinitary.run`,
    started: at("2026-12-03T10:14:20.000Z", 629_032),
  },
  {
    pid: 6412,
    parentPid: 7684,
    name: "Infinitary.exe",
    commandLine: `"${exe}" --type=utility --utility-sub-type=network.mojom.NetworkService --service-sandbox-type=none`,
    started: at("2026-12-03T10:14:21.000Z", 87_390),
  },
];

describe("which Infinitary.exe processes the Windows check reads as started on their own", () => {
  it("keeps a window whose starter exited, though a later Infinitary.exe holds the starter's id, and leaves out each one a running copy started", () => {
    expect(topApps(afterOpenHere).map(({ pid, parent }) => ({ pid, parent }))).toEqual([
      { pid: 7328, parent: "" },
      { pid: 7684, parent: "svchost.exe" },
    ]);
  });
});

// The update check failed with the hand-over's old window ended and its new one open, since the old
// window's number still answered (windows.yml run 53025381667). Repeated 80 times on two fresh
// machines, that number was twice a console Windows had just opened (run 53032208340): 10512 is
// one of the two, as Windows listed it before and after.
describe("which processes the Windows check reads as still running", () => {
  const window = { pid: 10512, started: at("2026-12-31T20:28:07.000Z", 466_209) };
  const seen = Date.parse("2026-12-31T20:28:12.000Z");
  const later = { pid: 10512, started: at("2026-12-31T20:28:24.000Z", 614_554) };

  it("keeps the process it saw and drops its number once a later process holds it", () => {
    expect(stillThere([10512], seen, [window])).toEqual([10512]);
    expect(stillThere([10512], seen, [later])).toEqual([]);
    expect(stillThere([10512], seen, [])).toEqual([]);
  });

  it("keeps each of several processes on its own, in the order asked", () => {
    const other = { pid: 3412, started: at("2026-12-31T20:27:50.000Z", 0) };
    expect(stillThere([3412, 10512], seen, [window, other])).toEqual([3412, 10512]);
    expect(stillThere([3412, 10512], seen, [later, other])).toEqual([3412]);
  });

  it("counts a holder Windows gives no start for as still running, so no wait for an end passes on it", () => {
    expect(stillThere([10512], seen, [{ pid: 10512, started: 0 }])).toEqual([10512]);
  });
});
