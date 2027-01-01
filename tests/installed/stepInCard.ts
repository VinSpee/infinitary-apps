import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { keyboard, openHere, openStep, pane, screen, seed, thread } from "../e2e/terminalStepCard";
import { typeInto } from "../e2e/windowKeys";
import { scratchDir } from "../helpers/scratchDirs";
import { type InstalledApp, launchInstalled } from "./installedApp";

/**
 * Writes each run's shell and answer beside the step, and off Windows the app's process that
 * holds the shell; then fails, or waits for the app's quit.
 */
const COMMAND =
  process.platform === "win32"
    ? `$name = Read-Host 'Name'; Add-Content receipt "$PID $name"; if ($name -eq 'stay') { Start-Sleep 600 }; exit 3`
    : `printf 'Name: '; read -r name; echo "$$ $name $PPID" >> receipt; [ "$name" = stay ] && sleep 600; exit 3`;

/**
 * Runs a step's command inside its card in an installed app, whose archive,
 * file list and fuses a source checkout does not have (docs/terminals.md,
 * "The installed app"): a run that ends gives its exit status to the step,
 * and `quit` ends the app during a second, whose shell then ends too. The
 * app's own process, `holder`, is not always the one launched: an AppImage
 * that unpacks itself runs the app as its child.
 */
export async function runStepInInstalledApp(
  quit: (app: InstalledApp, holder: number) => Promise<void>,
): Promise<void> {
  const folder = realpathSync(scratchDir("infinitary-terminal-folder-"));
  const receipt = join(folder, "receipt");
  let row: ReturnType<typeof seed> | undefined;
  const launched = await launchInstalled({
    seed: (userDataDir) => {
      row = seed(userDataDir, COMMAND, ["this-mac"], folder);
    },
  });
  if (!row) throw new Error("The step filed no row");
  try {
    const { page } = launched;
    await openStep(page, row);
    const answer = async (name: string) => {
      await openHere(page);
      await page.keyboard.press("Enter");
      await expect(screen(page)).toContainText("Name:", { timeout: 30_000 });
      await typeInto(keyboard(page), name);
      await page.keyboard.press("Enter");
    };
    await answer("go");
    await expect(pane(page)).toHaveAttribute("data-step-terminal-state", "ended");
    const { id } = row;
    await expect
      .poll(async () => (await thread(page, id)).join("\n"))
      .toContain("exited with status 3");

    await answer("stay");
    const ran = () => (existsSync(receipt) ? readFileSync(receipt, "utf8").trim() : "");
    await expect.poll(ran, { timeout: 30_000 }).toMatch(/^\d+ go.*\r?\n\d+ stay( \d+)?$/);
    const [, shell, holder] = (/(\d+) stay ?(\d*)$/.exec(ran()) ?? []).map(Number) as [
      number,
      number,
      number,
    ];
    expect(alive(shell)).toBe(true);
    await quit(launched, holder);
    await expect.poll(() => alive(shell), { timeout: 30_000 }).toBe(false);
  } finally {
    await launched.close();
  }
}

/** A container's first process never reads an orphan's status, so an ended shell stays a zombie there. */
function alive(pid: number): boolean {
  try {
    if (process.platform === "linux")
      return !/^State:\s*Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
