import { expect, type Locator, type Page } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import type { RequiredAction } from "../../src/shared/requiredActions";
import type { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { expandDock, nowRow, openGroup, pressRow } from "./rails";
import { shownCard, shownEntry } from "./stack";
import { pressKey, untilFocused } from "./windowKeys";

/**
 * A step only the captain can do that runs a command, filed and waiting (docs/required-actions.md).
 *
 * @journey-area src/core/terminalStep/
 */

export const TITLE = "Rebuild this Mac's system";

export function seed(
  userDataDir: string,
  command: string,
  on: string[],
  folder?: string,
): { key: string; id: string } {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    const source = seedTask(tasks, {
      id: "nix-source",
      title: "Add a flake input",
      status: "completed",
    });
    const action: RequiredAction = {
      id: "rebuild",
      target: "this Mac",
      title: TITLE,
      consequence: "Until then this Mac keeps its old system.",
      whyOnlyYou: "It needs your administrator password",
      instructions: ["Read the command in your terminal, then press Return."],
      criterion: "darwin-rebuild exits with status 0.",
      prerequisites: [],
      completion: { kind: "terminal" },
      terminal: { command, on, ...(folder ? { folder } : {}) },
    };
    tasks.delivery.declareRequiredActions(
      source.id,
      { cardId: "card-nix-1", offerId: "offer-1", actions: [action] },
      true,
    );
    const row = tasks.listOpen().find((record) => record.delivery?.captainAction);
    if (!row) throw new Error("The step filed no row");
    tasks.delivery.presentCaptainAction(row.id);
    tasks.delivery.deferCaptainAction(row.id);
    return { key: row.key, id: row.id };
  } finally {
    db.close();
  }
}

export async function showStep(
  launched: Awaited<ReturnType<typeof launchApp>>,
  row: ReturnType<typeof seed>,
) {
  const { app, page } = launched;
  await resizeWindow(app, page, { width: 1280, height: 900 });
  return { launched, page, card: await openStep(page, row), row };
}

/** Opens the step's card from the task list. */
export async function openStep(page: Page, row: ReturnType<typeof seed>) {
  await expandDock(page, "now");
  await openGroup(page, "waiting");
  await expect(nowRow(page, row.key)).toBeVisible();
  await pressRow(page, row.key);
  const card = shownCard(page, TITLE);
  await expect(card).toBeVisible();
  return card;
}

/** The terminal in the step's card, its drawn lines and the field that takes its keys. */
export const pane = (at: Page | Locator) => at.locator("[data-step-terminal]");
export const screen = (at: Page | Locator) => pane(at).locator("[data-terminal-rows]");
export const keyboard = (at: Page | Locator) => pane(at).getByRole("textbox");

/** Opens the shown card's terminal with the keyboard alone and waits for its prompt. */
export async function openHere(page: Page) {
  // The card's buttons move to the thread's column, outside its region, once it has a thread.
  const here = shownEntry(page).getByRole("button", { name: /^Run here/ });
  await expect(here).toBeVisible();
  await pressKey(here, "Enter");
  await expect(pane(page)).toHaveAttribute("data-step-terminal-state", "ready");
  await untilFocused(keyboard(page));
}

/** The step's own card, which the host draws for the task the step filed. */
export const stepCard = (taskId: string) => `card-fm-required-action-${taskId}`;

export const thread = (page: Page, taskId: string) =>
  page.evaluate(
    async (id) => (await window.infinitary.cards.thread(id)).messages.map((line) => line.text),
    stepCard(taskId),
  );
