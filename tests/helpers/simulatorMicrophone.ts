import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
import { join } from "node:path";
import { inVirtualMac } from "../e2e/virtualMac.ts";

const ASKS = "com.apple.CoreSimulator.SimulatorTrampoline";

/**
 * Answers macOS's own microphone question for the simulators of a check's throwaway virtual Mac. A simulator plays sound
 * through a device that also has the Mac's input, so macOS asks for SimulatorTrampoline, which runs every simulated app.
 * It asks at the first sound any part makes, such as a notification's, and while that question waits every later sound
 * waits with it, even once the permission is there: after nine seconds WebKit ends its GPU process and takes a
 * capturing card with it. So the gate answers before it starts a simulator, and macOS never asks
 * (docs/ios.md, `INFINITARY_TEST_CAPTURE_DEVICES`). tccd reads the new row by itself.
 * A Mac someone uses is left alone: its own person answers there.
 */
export function allowSimulatorMicrophone(): void {
  if (!process.env.CI || !inVirtualMac()) return;
  const requirement = execFileSync("csreq", ["-r-", "-b", "/dev/stdout"], {
    input: `identifier "${ASKS}" and anchor apple`,
  }).toString("hex");
  if (!requirement.startsWith("fade0c00")) throw new Error("csreq wrote no code requirement");
  // The home this process was given may be a scratch one; macOS reads the account's own.
  const database = join(userInfo().homedir, "Library/Application Support/com.apple.TCC/TCC.db");
  execFileSync("sqlite3", [
    "-cmd",
    ".timeout 30000",
    database,
    "INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, csreq, flags, indirect_object_identifier) " +
      `VALUES ('kTCCServiceMicrophone', '${ASKS}', 0, 2, 3, 1, X'${requirement}', 0, 'UNUSED')`,
  ]);
}
