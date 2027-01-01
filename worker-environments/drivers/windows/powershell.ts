import { spawn } from "node:child_process";
import { providerFailed } from "../../lib/protocol.ts";
import { lastLine, type RuntimeEnv } from "../container/runtimes.ts";

/** How long after its end its last words may still arrive. */
const STREAMS_MS = 500;

/**
 * Runs a script in Windows' own PowerShell, with `given` as its $given, and
 * gives what it wrote. The values go in through the input, so nothing in them
 * is read as part of the script.
 */
export async function powershell(
  script: string,
  given: object = {},
  env?: RuntimeEnv,
): Promise<string> {
  const whole = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
try {
  $given = [Console]::In.ReadToEnd() | ConvertFrom-Json
  ${script}
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}`;
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(whole, "utf16le").toString("base64");
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      { stdio: "pipe", windowsHide: true, ...(env && { env: env() }) },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(given));
    child.once("error", (error) =>
      reject(providerFailed(`powershell.exe: ${error.message}`, true)),
    );
    const done = (code: number | null) => {
      if (code === 0) resolve(stdout.trim());
      else {
        // Hyper-V says what failed first, and why last.
        const why = lastLine(stderr) || `PowerShell ended with ${code}`;
        reject(providerFailed(why, true));
      }
    };
    child.once("close", done);
    // A program it started can hold its streams open for as long as that runs.
    child.once("exit", (code) => {
      const late = setTimeout(() => {
        done(code);
        child.stdout.destroy();
        child.stderr.destroy();
      }, STREAMS_MS);
      child.once("close", () => clearTimeout(late));
    });
  });
}
