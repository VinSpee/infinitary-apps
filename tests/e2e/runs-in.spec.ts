import { existsSync, writeFileSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { builtAppDir, type LaunchedApp, launchApp } from "./launch";
import { openProject, projectLine, taskWorktrees } from "./projects";
import { promptInput } from "./prompt";
import { served } from "./providerRequest";
import { focusOn, pressWindowKey, typeInto } from "./windowKeys";

/**
 * A project's Runs in (docs/worker-environments.md, "In the app"; design skill
 * `components/devices/RunsIn`), from the ask to run crewmates in local
 * containers beside working copies (INF-18770's approved plan).
 *
 * The podman on this app's search path is installed and never answers, as when
 * its machine is off, so the start is refused on every computer alike. A
 * container that does open is the Docker journey's
 * (`.github/workflows/worker-environments.yml`).
 *
 * For Hyper-V the app takes this computer for a Windows PC as it asks for its
 * runtimes, and the PowerShell on its search path answers as Windows does for
 * an account outside the Hyper-V Administrators (INF-18979's goal: "only the
 * person can give" that membership, "as a declared step"). Windows itself is
 * `src/core/environments/windowsLinux.integration.test.ts`'s.
 */

const CHOICES = [
  {
    runtime: "podman",
    name: "Podman",
    program: ["podman", "echo 'Cannot connect to Podman' >&2\nexit 125"],
    onWindows: false,
    mark: m.settingsProjectsRunsInStopped(),
    refusal: m.crewmateContainerStoppedHere({ runtime: "Podman" }),
  },
  {
    runtime: "hyperv",
    name: "Hyper-V",
    program: ["powershell.exe", "cat >/dev/null\necho '{\"denied\":true}'"],
    onWindows: true,
    mark: m.settingsProjectsRunsInNeedsAccess(),
    refusal: m.crewmateContainerNeedsAccessHere({
      runtime: "Hyper-V",
      command: `Start-Process powershell -Verb RunAs -ArgumentList "-Command Add-LocalGroupMember -SID S-1-5-32-578 -Member '$env:USERDOMAIN\\$env:USERNAME'"`,
    }),
  },
] as const;

/** A main entry in which only the question about a container runtime reads this computer as a Windows PC. */
function windowsRuntimesEntry(): string {
  const appDir = builtAppDir();
  const entry = join(scratchDir("infinitary-windows-runtimes-entry-"), "entry.mjs");
  writeFileSync(
    entry,
    `
    import { app } from "electron";
    const platform = process.platform;
    Object.defineProperty(process, "platform", {
      configurable: true,
      get: () => (/\\bruntimeFact\\b/.test(new Error().stack ?? "") ? "win32" : platform),
    });
    app.setAppPath(${JSON.stringify(appDir)});
    await import(${JSON.stringify(pathToFileURL(join(appDir, "out/main/index.js")).href)});
  `,
  );
  return entry;
}

let app: LaunchedApp;

test.afterEach(async () => {
  await app.close();
});

for (const { runtime, name, program, onWindows, mark, refusal } of CHOICES) {
  test(`a project set to ${name} keeps the choice, and a start its runtime cannot hold is refused before a copy is made`, async () => {
    process.env.PI_OFFLINE = "1";
    const bin = join(scratchDir("infinitary-e2e-runs-in-"), "bin");
    await mkdir(bin, { recursive: true });
    const [file, answers] = program;
    await writeFile(join(bin, file), `#!/bin/sh\n${answers}\n`);
    await chmod(join(bin, file), 0o755);
    app = await launchApp({
      withMockProvider: true,
      env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
      ...(onWindows && { entry: windowsRuntimesEntry() }),
    });
    const { page } = app;
    const { repo } = await page.evaluate(() =>
      window.infinitary.repos.setup({ kind: "init", name: "website" }),
    );
    const word = projectLine(page, repo.id).getByText(
      m.settingsProjectsRowRunsIn({ runtime: name }),
      { exact: true },
    );

    await test.step("the keyboard picks it, and the project's line says so", async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "Projects", exact: true }).click();
      await expect(projectLine(page, repo.id)).toBeVisible();
      await expect(word).toHaveCount(0);
      const settings = await openProject(page, repo.id);
      const runsIn = settings.getByRole("combobox", { name: m.settingsProjectsRunsIn() });
      await expect(runsIn).toHaveValue("");
      // The captain's answer on INF-18976's review: the chosen computer's apps are marked.
      await expect(runsIn.locator(`option[value="${runtime}"]`)).toHaveText(
        `${name}\u2003${mark}`,
        {
          timeout: 15_000,
        },
      );
      await focusOn(runsIn);
      await runsIn.pressSequentially(name);
      await page.keyboard.press("Enter");
      await expect(runsIn).toHaveValue(runtime);
      await page.locator("[data-project-back]").click();
      await expect(word).toBeVisible();
      await page.keyboard.press("Escape");
    });

    await test.step("a task started there is refused in words, with no working copy made", async () => {
      if (!app.mockProvider) throw new Error("Asking the first mate needs the mock provider");
      await waitForFirstmateIdle(page);
      const words = "Fix the footer of the website.";
      const answer = app.mockProvider.scriptFirstmateTurn(
        served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
        [
          {
            name: "spawn_crewmate",
            args: {
              title: "Fix the footer",
              goal: "The footer is fixed.",
              user_words: words,
              repo_id: repo.id,
              shape: { kind: "fix", skipped_plan_because: "A one-line fix" },
            },
          },
        ],
      );
      const input = promptInput(page);
      await pressWindowKey(app.app, "l", ["meta"]);
      await expect(input).toBeFocused();
      await typeInto(input, words);
      await input.press("Enter");
      await expect.poll(() => answer.outcome().state, { timeout: 30_000 }).toBe("closed");

      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              const { tasks } = await window.infinitary.tasks.board();
              const task = tasks.find((one) => one.title === "Fix the footer");
              return task ? JSON.stringify(await window.infinitary.tasks.detail(task.id)) : "";
            }),
          { timeout: 30_000 },
        )
        .toContain(JSON.stringify(refusal).slice(1, -1));
      expect(existsSync(repo.path)).toBe(true);
      expect(taskWorktrees(repo.path)).toEqual([]);
    });
  });
}
