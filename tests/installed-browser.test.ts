import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type BrowserMachine,
  INSTALLED_BROWSER_FILES,
  installedBrowser,
  installedBrowserRefusal,
  requireInstalledBrowsers,
} from "../scripts/installed-browser.ts";
import { MAC_UNIT_FILES } from "../scripts/mac-unit-tests.ts";
import { unitFiles } from "../scripts/unit-files.ts";
import { windowsOnlyTests } from "../scripts/windows-paths.ts";
import {
  browserFindings,
  browserFindingsIn,
  startsInstalledBrowser,
  testsAndScripts,
} from "./lint/installedBrowsers";

/**
 * INF-24307, the captain's approved repo rule: no test or script starts an installed Chrome or Edge on a computer
 * someone uses, whichever command runs it.
 */
const ROOT = resolve(import.meta.dirname, "..");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("whether a run may start an installed browser", () => {
  /** Every machine a run can find itself on, by all the owner reads. */
  const machines = (["darwin", "win32", "linux"] as const).flatMap((platform) =>
    [undefined, "", "false", "true"].flatMap((actions) =>
      [undefined, "", "self-hosted", "github-hosted"].flatMap((runner) =>
        [false, true].flatMap((virtual) =>
          [false, true].map((marked) => ({ platform, actions, runner, virtual, marked })),
        ),
      ),
    ),
  );
  const refused = (machine: (typeof machines)[number]) =>
    installedBrowserRefusal({
      ...machine,
      virtual: () => machine.virtual,
      marked: () => machine.marked,
    } satisfies BrowserMachine) !== undefined;

  // Formal verification, bounded check: all 192 machines.
  it("refuses every Mac and Windows PC but a check machine and a marked virtual Mac, and never Linux", () => {
    expect(machines).toHaveLength(192);
    const wrong = machines.filter((machine) => {
      const { platform, actions, runner, virtual, marked } = machine;
      const hostedCheck = actions === "true" && runner === "github-hosted";
      let someones = false;
      if (platform === "win32") someones = !hostedCheck;
      if (platform === "darwin" && !hostedCheck) {
        // A real Mac is a person's, whatever a shell or a file on it says.
        if (!virtual) someones = true;
        // A virtual one is a person's too until a check runs on it or its maker marks it as thrown away.
        else someones = actions !== "true" && !marked;
      }
      return refused(machine) !== someones;
    });
    expect(wrong).toEqual([]);
  });

  it("says why, and where the tests run instead", () => {
    const refusal = installedBrowserRefusal({
      platform: "darwin",
      actions: undefined,
      runner: undefined,
      virtual: () => false,
      marked: () => false,
    });
    expect(refusal).toContain("its windows would open over the work of whoever uses it");
    expect(refusal).toContain(
      "They run on a check machine, on Linux, or on a disposable virtual Mac",
    );
    expect(() => requireInstalledBrowsers("The phone check's browser part", refusal)).toThrow(
      `The phone check's browser part needs an installed browser. ${refusal}`,
    );
  });

  it("skips the cases with the reason printed, and fails a check machine that refuses", () => {
    const printed = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("GITHUB_ACTIONS", undefined);
    expect(installedBrowser("chrome", "why it may not")).toBeUndefined();
    expect(printed.mock.calls).toEqual([["Skipped, not passed: why it may not"]]);
    vi.stubEnv("GITHUB_ACTIONS", "true");
    expect(() => installedBrowser("chrome", "why it may not")).toThrow("why it may not");
  });
});

describe("the one way to an installed browser", () => {
  /** The files that may name one, and why each starts none past the owner. */
  const NAMES: Readonly<Record<string, string>> = {
    "scripts/installed-browser.ts": "the owner",
    "scripts/release-announce.ts":
      "asks the owner before it draws the release card, on hosted Linux",
    "scripts/windows-feasibility/browser.ts": "started by probes.ts, which asks the owner first",
    "src/main/host/chrome/findChrome.test.ts": "the finder's own test, on invented files",
    "tests/fixtures/opened-window/entry.ts":
      "started by task-browser-opened-window.spec.ts in the journeys' environment, which pins the engine",
    "tests/helpers/browserProgram.ts":
      "reads the mode of the sandbox helper beside the Edge the owner found",
    "tests/installed-browser.test.ts": "this check's planted files",
    "tests/own-session-steps.test.ts": "a stand-in program of that name",
    "tests/release-workflows-journey-requests.test.ts": "a workflow step's own words",
  };

  it("is the owner: no test or script finds a browser by itself", () => {
    const found = browserFindingsIn(ROOT, testsAndScripts(ROOT));
    const others = [...found]
      .filter(([file]) => !Object.hasOwn(NAMES, file))
      .map(
        ([file, [first]]) =>
          `${file}:${first?.line} ${first?.text}: take it from scripts/installed-browser.ts`,
      );
    expect(others).toEqual([]);
    expect(Object.keys(NAMES).filter((file) => !found.has(file))).toEqual([]);
  });

  it.each([
    [
      "the app's own finder",
      `import { findChrome as find } from "./findChrome";\nfind("darwin", {}, "/Users/sam");`,
    ],
    [
      "its path written out",
      'const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";',
    ],
    [
      "Edge's path on Windows",
      "const edge = `$" + "{root}\\\\Microsoft\\\\Edge\\\\Application\\\\msedge.exe`;",
    ],
    ["Playwright's channel", 'await chromium.launch({ channel: "chrome" });'],
    ["macOS's open", 'spawnSync("/usr/bin/open", ["-a", "Google Chrome", url]);'],
    ["a task browser host whose engine nothing decides", "const host = createTaskBrowserHost();"],
  ])("sees %s", (_way, source) => {
    expect(browserFindings(source, "src/main/host/new.test.ts")).not.toEqual([]);
  });

  it("leaves the built-in engine and Playwright's own Chromium alone", () => {
    for (const source of [
      'import { launchApp } from "./launch";\ncreateTaskBrowserHost();',
      'await chromium.launch({ channel: "chromium" });',
      'expect(page.getByText("Google Chrome")).toBeVisible();',
    ])
      expect(browserFindings(source, "tests/e2e/new.spec.ts")).toEqual([]);
  });

  // `pnpm test:repeats` names these files as owed to the machine each one's place says.
  it("lists every Vitest file that starts one, each in the job its place names", () => {
    const starting = unitFiles(ROOT).filter(
      (file) =>
        file !== "tests/installed-browser.test.ts" &&
        startsInstalledBrowser(readFileSync(join(ROOT, file), "utf8")),
    );
    expect(Object.keys(INSTALLED_BROWSER_FILES).toSorted()).toEqual(starting);
    const at = (...places: string[]) =>
      Object.keys(INSTALLED_BROWSER_FILES).filter((file) =>
        places.includes(INSTALLED_BROWSER_FILES[file] ?? ""),
      );
    const mac = new Set<string>(MAC_UNIT_FILES);
    expect(starting.filter((file) => mac.has(file))).toEqual(at("mac", "macAndWindows").toSorted());
    const windows = new Set(windowsOnlyTests(ROOT));
    expect(starting.filter((file) => windows.has(file))).toEqual(
      at("windows", "macAndWindows").toSorted(),
    );
    const policy = readFileSync(
      join(ROOT, ".github/workflows/installed-browser-policy.yml"),
      "utf8",
    );
    for (const file of at("policy")) expect(policy).toContain(file);
  });
});
