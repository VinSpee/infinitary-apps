import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { bringArguments, darwinFront, readDarwinFront } from "./darwinFront";

const ask = (args: string[]) => execFileSync("/usr/bin/lsappinfo", args, { encoding: "utf8" });

/** The process of the app in front by macOS's own command, if there is one. */
function toldByMacOS(): number | undefined {
  const pid = /pid"?\s*=\s*(\d+)/.exec(ask(["info", "-only", "pid", ask(["front"]).trim()]))?.[1];
  return pid === undefined ? undefined : Number(pid);
}

/**
 * The name of a process's program by macOS's own command, which prints
 * `executable path=` on macOS 27 and `"CFBundleExecutablePath"=` before it.
 */
const programByMacOS = (pid: number) =>
  /(?:executable path|ExecutablePath"?)\s*=\s*"(?:.*\/)?([^/"]+)"/.exec(
    ask(["info", "-only", "executablepath", `${pid}`]),
  )?.[1];

const noNotices = {
  subscribeWorkspaceNotification: () => 1,
  unsubscribeWorkspaceNotification: () => undefined,
};

// The native calls and the script answer as AppKit does. Which app is in
// front is the person's, so the checks only read it, and ask for this
// process, which is no app, so nothing moves.
describe.skipIf(process.platform !== "darwin")("the app in front on a Mac", () => {
  it("reads the app macOS says is in front", ({ skip }) => {
    const front = darwinFront(noNotices);
    if (!front) throw new Error("AppKit did not load.");
    // The person may go to another app between two readings.
    const told = toldByMacOS();
    const pid = front.pid();
    const toldAfter = toldByMacOS();
    if (told === undefined || toldAfter === undefined) return skip("No app is in front.");
    expect([told, toldAfter]).toContain(pid);
  });

  it("names an app's program as macOS does, and none for a process that is no app", ({ skip }) => {
    const front = readDarwinFront(noNotices);
    if (!front) throw new Error("AppKit did not load.");
    const pid = front.pid();
    if (pid === undefined) return skip("No app is in front.");
    expect(front.program(pid)).toBe(programByMacOS(pid));
    expect(front.program(pid)).toBeTruthy();
    expect(front.program(process.pid)).toBeUndefined();
  });

  it("reads every ask for a process that is no app, and ends with its input", () => {
    const ended = spawnSync("/usr/bin/osascript", bringArguments(), {
      input: `${process.pid}\n${process.pid}\n`,
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(ended).toMatchObject({ status: 0, stderr: "" });
  });
});
