import { type ChildProcess, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { scratchDir } from "./scratchDirs";

const POWERSHELL = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

/** A program that has `path` open as an editor or a scanner does: others may read and write it, not move it. */
export async function holdOpen(path: string): Promise<{ letGo: () => Promise<void> }> {
  const script = join(scratchDir("infinitary-held-open-"), "hold.ps1");
  writeFileSync(
    script,
    [
      "param([string]$Path)",
      "$file = [System.IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')",
      "Write-Output 'held'",
      "[void][Console]::In.ReadLine()",
      "$file.Close()",
    ].join("\n"),
  );
  const program: ChildProcess = spawn(
    POWERSHELL,
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-Path", path],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  onTestFinished(() => void program.kill());
  await new Promise<void>((resolve, reject) => {
    program.stdout?.once("data", () => resolve());
    program.once("exit", (code) => reject(new Error(`The holder ended with ${code}.`)));
  });
  return {
    letGo: () =>
      new Promise<void>((resolve) => {
        program.once("exit", () => resolve());
        program.stdin?.end("\n");
      }),
  };
}
