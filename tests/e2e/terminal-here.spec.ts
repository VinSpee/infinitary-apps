import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { joinHome } from "../../src/core/helper/join";
import { scratchDir } from "../helpers/scratchDirs";
import { FIRST_CONTACT_TIMEOUT_MS } from "./helperContact";
import { startHelper } from "./helperRun";
import { type LaunchedApp, launchApp } from "./launch";
import { keyboard, openHere, pane, screen, seed, showStep, thread } from "./terminalStepCard";
import { HOME_NAME, inReach, twoComputers } from "./twoComputers";
import { focusOn, pressKey, pressWindowKey, typeInto, untilFocused } from "./windowKeys";

/**
 * Run here (docs/terminals.md, "A step in its card"): a step only the
 * captain can do runs in a terminal inside its own card, in a real shell.
 * Nothing runs until Return, a prompt is answered in the card, and how the
 * command ended reaches the step as a run in their own terminal does.
 */

/** What the failing command prints. */
const NO_FLAKE = "error: no flake";

/** What the command that reads lines answers each with. */
const got = (line: string) => `got <${line}>`;

const statusOf = (page: Page, key: string) =>
  page.evaluate(
    async (wanted) =>
      (await window.infinitary.tasks.board()).tasks.find((task) => task.key === wanted)?.status,
    key,
  );

/** Every file under `dir` that holds `words`. */
function holding(dir: string, words: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => readFileSync(path).includes(words));
}

test("a step asks for a password in its card, by keyboard alone, and completes on exit 0", async () => {
  const userDataDir = scratchDir("infinitary-terminal-here-");
  const folder = realpathSync(scratchDir("infinitary-terminal-folder-"));
  const receipt = join(folder, "receipt");
  // Typed and shown words that no file may keep: the thread's last 200 lines hold the second
  // prompt, and leave out the answer the shell echoed there.
  const [typed, echoed, shown] = ["typed-4f1c", "echoed-7d3a", "shown-9b2e"];
  const command = [
    `printf '%s%s\\n' shown- 9b2e`,
    `printf 'Password: '; stty -echo; read -r word; stty echo`,
    `i=0; while [ $i -lt 300 ]; do i=$((i+1)); echo "line $i"; done`,
    `printf 'Name: '; read -r name`,
    `[ "$word$name" = "$(printf '%s%s' typed- 4f1c echoed- 7d3a)" ] && pwd > receipt && echo switched`,
  ].join("\n");
  const row = seed(userDataDir, command, ["this-mac"], folder);
  const launched = await launchApp({ userDataDir });
  try {
    const { page } = await showStep(launched, row);
    await openHere(page);
    await expect(pane(page).locator("[data-step-terminal-command]")).toContainText(
      command.split("\n")[1] as string,
    );
    // Only a Return of its own runs it: not other keys, and not one still held from Run here.
    await typeInto(keyboard(page), "x ");
    const ran = await page.evaluate(async (key) => {
      const held = { key: "Enter", code: "Enter", repeat: true, bubbles: true };
      for (let times = 0; times < 3; times++)
        document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", held));
      // A start would have been asked for before this read, so its answer names the run.
      const { tasks } = await window.infinitary.tasks.board();
      return tasks.find((task) => task.key === key)?.requiredAction?.run ?? "nothing";
    }, row.key);
    expect(ran).toBe("nothing");
    await expect(pane(page)).toHaveAttribute("data-step-terminal-state", "ready");
    await page.keyboard.press("Enter");
    await expect(screen(page)).toContainText("Password:");
    await expect(screen(page)).toContainText(shown);
    expect(existsSync(receipt)).toBe(false);
    // F6 takes the keyboard out of the terminal, and it comes back.
    await pressWindowKey(launched.app, "F6");
    await expect(keyboard(page)).not.toBeFocused();
    await focusOn(keyboard(page));
    await typeInto(keyboard(page), typed);
    await page.keyboard.press("Enter");
    await expect(screen(page)).toContainText("Name:");
    await typeInto(keyboard(page), echoed);
    await expect(screen(page)).toContainText(echoed);
    await page.keyboard.press("Enter");
    await expect
      .poll(() => thread(page, row.id))
      .toContainEqual(
        expect.stringMatching(
          /^It ran in this card on .+ and exited with status 0\.\n\n(line \d+\n){198}Name: *\nswitched$/,
        ),
      );
    await expect.poll(() => statusOf(page, row.key)).toBe("done");
    expect(readFileSync(receipt, "utf8").trim()).toBe(folder);
  } finally {
    await launched.close();
  }
  expect(holding(userDataDir, "line 299").length).toBeGreaterThan(0);
  for (const words of [typed, echoed, shown]) expect(holding(userDataDir, words)).toEqual([]);
});

test("a command hears Esc and Control+C, and one that exits 3 offers the step again", async () => {
  const userDataDir = scratchDir("infinitary-terminal-here-");
  const command = [
    `trap 'i=0; while [ $i -lt 300 ]; do i=$((i+1)); echo "line $i"; done; echo "${NO_FLAKE}"; exit 3' INT`,
    `echo ready; read -r keys; printf '%s' "$keys" | od -An -tx1; sleep 60`,
  ].join("\n");
  const row = seed(userDataDir, command, ["this-mac"]);
  const launched = await launchApp({ userDataDir });
  try {
    const { page } = await showStep(launched, row);
    await openHere(page);
    await page.keyboard.press("Enter");
    await expect(screen(page)).toContainText("ready");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(screen(page)).toContainText("1b");
    await page.keyboard.press("Control+C");
    await expect(pane(page)).toHaveAttribute("data-step-terminal-state", "ended");
    await expect(screen(page)).toContainText(NO_FLAKE);
    await expect
      .poll(() => thread(page, row.id))
      .toContainEqual(
        expect.stringMatching(/exited with status 3\.\n\n(line \d+\n){199}error: no flake$/),
      );
    expect(await statusOf(page, row.key)).toBe("open");
    await openHere(page);
    await pressKey(pane(page).getByRole("button", { name: m.cardTerminalClose() }), "Enter");
    await expect(pane(page)).toHaveCount(0);
  } finally {
    await launched.close();
  }
});

test("a window elsewhere loses its link, then closes, and the command runs on", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-terminal-here-");
  const folder = realpathSync(scratchDir("infinitary-terminal-folder-"));
  // The end of each typed line, which the command never prints, so a file holds it only as typed.
  const end = "-5e1b";
  const command = [
    `{ echo $PPID; pwd; } > receipt; echo ready`,
    `while read -r line; do echo "got <\${line%-*}>"; [ "$line" = done ] && exit 0; done`,
  ].join("\n");
  const row = seed(userDataDir, command, ["this-mac"], folder);
  const two = await twoComputers(userDataDir);
  let again: LaunchedApp | undefined;
  try {
    const { page } = await showStep(two.view, row);
    await openHere(page);
    await page.keyboard.press("Enter");
    await expect(screen(page)).toContainText("ready");
    // The named computer's service started the shell, not the one in front of the person.
    const service = await two.home.app.evaluate(() => process.pid);
    expect(readFileSync(join(folder, "receipt"), "utf8")).toBe(`${service}\n${folder}\n`);
    await typeInto(keyboard(page), `one${end}`);
    await page.keyboard.press("Enter");
    await expect(screen(page)).toContainText(got("one"));

    two.link.hold("to the home");
    two.link.hold("from the home");
    two.link.cut();
    await expect(pane(page)).toHaveAttribute("data-step-terminal-state", "lost");
    const [before, after] = m.cardTerminalLost({ computer: HOME_NAME, time: "|" }).split("|");
    const words = pane(page).locator("[data-step-terminal-words]");
    await expect(words).toContainText(before as string);
    await expect(words).toContainText(after as string);
    await typeInto(keyboard(page), "lost");
    await page.keyboard.press("Enter");
    two.link.release();
    await expect(pane(page)).toHaveAttribute("data-step-terminal-state", "open");
    await typeInto(keyboard(page), `two${end}`);
    await page.keyboard.press("Enter");
    await expect(screen(page)).toContainText(got("two"));
    await expect(screen(page)).not.toContainText("lost");

    await two.view.close();
    again = await launchApp({
      userDataDir: two.view.userDataDir,
      env: { INFINITARY_DEVICE_NAME: "MacBook Pro" },
    });
    await inReach(again.page);
    await showStep(again, row);
    await showStep(two.home, row);
    // Both windows show each line once and in order, and neither shows what was refused.
    const lines = ["ready", `one${end}`, got("one"), `two${end}`, got("two")];
    for (const at of [two.home.page, again.page]) {
      // A run this window did not start is covered while personal details are hidden.
      await pressKey(pane(at).getByRole("button", { name: m.cardTerminalShow() }), "Enter");
      await untilFocused(keyboard(at));
      await expect(screen(at)).toHaveText(new RegExp(`^\\s*${lines.join("\\s*")}\\s*$`));
    }
    await typeInto(keyboard(again.page), "done");
    await again.page.keyboard.press("Enter");
    await expect.poll(() => statusOf(two.home.page, row.key)).toBe("done");
    expect((await thread(two.home.page, row.id)).at(-1)).toMatch(
      new RegExp(`^${m.cardRequiredActionHereRan({ computer: HOME_NAME, exit: "0" })}`),
    );
  } finally {
    await again?.close();
    await two.close();
  }
  for (const dir of [userDataDir, two.view.userDataDir]) expect(holding(dir, end)).toEqual([]);
});

test("a step for a computer that runs work runs in that computer's service", async () => {
  test.setTimeout(120_000);
  const userDataDir = scratchDir("infinitary-terminal-here-");
  const folder = realpathSync(scratchDir("infinitary-terminal-folder-"));
  const dataDir = realpathSync(scratchDir("infinitary-terminal-computer-"));
  let home = await launchApp({ userDataDir });
  let stop = async () => {};
  try {
    const invite = await home.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "work" }),
    );
    const joined = await joinHome({
      text: invite.link,
      dataDir,
      io: { say: () => {}, ask: async () => "yes" },
      // Another account of this computer, as a second computer would be.
      device: {
        name: HOME_NAME,
        user: { name: "builder", uid: (process.getuid?.() ?? userInfo().uid) + 1000 },
      },
      timeoutMs: 5_000,
    });
    if (!joined.ok) throw new Error(joined.reason);
    await home.close();
    // The service runs in this test's own process, so its shells are this process's.
    const service = `runs in ${process.pid}`;
    const command = `echo "runs in $PPID"; read -r line; echo "${got("$line")}"; pwd > receipt`;
    const row = seed(userDataDir, command, [joined.grant.deviceId], folder);
    home = await launchApp({ userDataDir });
    const started = startHelper({ dataDir, say: () => {}, retryMs: [50], log: () => {} });
    if (!started.ok) throw new Error(started.reason);
    stop = () => started.run.stop();
    await expect
      .poll(() => started.run.state().contact, { timeout: FIRST_CONTACT_TIMEOUT_MS })
      .toBe("in-reach");
    const { page } = await showStep(home, row);
    await openHere(page);
    await page.keyboard.press("Enter");
    await expect(screen(page)).toContainText(service);
    await typeInto(keyboard(page), "there");
    await page.keyboard.press("Enter");
    await expect.poll(() => statusOf(page, row.key)).toBe("done");
    expect(readFileSync(join(folder, "receipt"), "utf8").trim()).toBe(folder);
    const said = (await thread(page, row.id)).at(-1);
    expect(said).toContain(m.cardRequiredActionHereRan({ computer: HOME_NAME, exit: "0" }));
    expect(said).toContain(`${service}\n`);
  } finally {
    await stop();
    await home.close();
  }
});
