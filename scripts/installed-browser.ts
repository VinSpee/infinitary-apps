import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { findInstalledBrowser } from "../src/main/host/chrome/findChrome.ts";

/**
 * Whether a test or a script may start the Google Chrome or Microsoft Edge installed on the computer it runs on
 * (docs/testing/installed-browsers.md). Chrome started for a test opens real windows over the
 * work of whoever uses that Mac or Windows PC, so only a check machine, a disposable virtual machine marked as one and
 * Linux, where the engine's Chrome has no window, may. Every test and script asks here, and
 * tests/installed-browser.test.ts fails on one that finds an installed browser by itself.
 */

/** Where a file that starts an installed browser runs, in the words its refusal and `pnpm test:repeats` print. */
export const INSTALLED_BROWSER_PLACES = {
  mac: "a Mac check machine: verify.yml's `mac_unit_files` request for an edited file, and the merge batch's Mac unit job",
  windows: "a Windows check machine: windows.yml's tests job, which the branch check starts",
  macAndWindows:
    "a Mac check machine: verify.yml's `mac_unit_files` request for an edited file, and the merge batch's Mac unit job; and a Windows one: windows.yml's tests job, which the branch check starts",
  policy: "a hosted Linux machine: installed-browser-policy.yml, requested on the branch",
  linux: "Linux: the branch check",
} as const;

export type InstalledBrowserPlace = keyof typeof INSTALLED_BROWSER_PLACES;

/** Every Vitest file that starts an installed browser, and where its cases run. */
export const INSTALLED_BROWSER_FILES: Readonly<Record<string, InstalledBrowserPlace>> = {
  "src/main/host/chrome/chromeEngine.clientCertificate.integration.test.ts": "linux",
  "src/main/host/chrome/chromeEngine.integration.test.ts": "mac",
  "src/main/host/chrome/chromeEngine.linuxDesktop.integration.test.ts": "linux",
  "src/main/host/chrome/chromeEngine.ownBrowser.integration.test.ts": "mac",
  "src/main/host/chrome/chromeEngine.profiles.integration.test.ts": "mac",
  "src/main/host/chrome/chromePictures.windows.integration.test.ts": "windows",
  "src/main/host/chrome/chromeReach.integration.test.ts": "mac",
  "src/main/host/chrome/chromeRows.integration.test.ts": "macAndWindows",
  "src/main/host/chrome/installedBrowserPolicy.integration.test.ts": "policy",
};

/**
 * The file that marks a disposable virtual Mac (scripts/virtual-mac/vm.sh, `mark_disposable_vm`). A file of the
 * machine rather than a setting of the shell, since any shell can carry a setting to a person's Mac.
 */
export const DISPOSABLE_VM_MARK = "/etc/infinitary-disposable-vm";

export type BrowserMachine = {
  platform: NodeJS.Platform;
  /** GITHUB_ACTIONS and RUNNER_ENVIRONMENT, as GitHub's runner sets them. */
  actions: string | undefined;
  runner: string | undefined;
  /** The kernel's own reading that this Mac is a virtual machine, read only where the answer turns on it. */
  virtual: () => boolean;
  marked: () => boolean;
};

let virtualMac: boolean | undefined;

function thisMachine(): BrowserMachine {
  return {
    platform: process.platform,
    actions: process.env.GITHUB_ACTIONS,
    runner: process.env.RUNNER_ENVIRONMENT,
    virtual: () => {
      if (virtualMac === undefined) {
        const reading = spawnSync("/usr/sbin/sysctl", ["-n", "kern.hv_vmm_present"], {
          encoding: "utf8",
          timeout: 10_000,
        });
        virtualMac = reading.status === 0 && reading.stdout.trim() === "1";
      }
      return virtualMac;
    },
    marked: () => existsSync(DISPOSABLE_VM_MARK),
  };
}

/** Why a run here starts no installed browser, or undefined where it may. */
export function installedBrowserRefusal(machine: BrowserMachine = thisMachine()): string | undefined {
  if (machine.platform === "linux") return undefined;
  const actions = machine.actions === "true";
  if (actions && machine.runner === "github-hosted") return undefined;
  // A project's own runner can be a real Mac, and a mark can be copied to one: the kernel's reading decides both.
  if (machine.platform === "darwin" && (actions || machine.marked()) && machine.virtual()) return undefined;
  const computer = machine.platform === "darwin" ? "Mac" : "Windows PC";
  return `Tests and scripts start no installed Google Chrome or Microsoft Edge on this ${computer}, because its windows would open over the work of whoever uses it (docs/testing/installed-browsers.md). They run on a check machine, on Linux, or on a disposable virtual Mac marked with ${DISPOSABLE_VM_MARK}.`;
}

/** Stops a run that was asked by name for an installed browser and may not start one. */
export function requireInstalledBrowsers(asked: string, refusal = installedBrowserRefusal()): void {
  if (refusal) throw new Error(`${asked} needs an installed browser. ${refusal}`);
}

/**
 * This computer's own copy of an installed browser, or undefined where it has none or the run may not start it. A
 * refusal is printed, so the cases that skip for it say why; on a check machine it fails instead, since a check that
 * skipped them there would read as having run them.
 */
export function installedBrowser(
  browser: "chrome" | "edge",
  refusal = installedBrowserRefusal(),
): string | undefined {
  if (!refusal) return findInstalledBrowser(browser, process.platform, process.env, homedir());
  if (process.env.GITHUB_ACTIONS === "true") throw new Error(refusal);
  console.warn(`Skipped, not passed: ${refusal}`);
  return undefined;
}

/** Where a Vitest file that starts an installed browser runs, or undefined for any other file. */
export function installedBrowserPlace(file: string): string | undefined {
  const place = Object.hasOwn(INSTALLED_BROWSER_FILES, file) ? INSTALLED_BROWSER_FILES[file] : undefined;
  return place && INSTALLED_BROWSER_PLACES[place];
}
