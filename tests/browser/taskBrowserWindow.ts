import * as m from "@shared/i18n/messages.generated";
import type { TaskBrowserFact } from "@shared/taskBrowser";
import { expect } from "vitest";
import { page } from "vitest/browser";
import { CREWMATE_FILES_TASK as TASK_ID } from "../fixtures/crewmateTabFiles";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * The window on a task's browser whose computer the test speaks for. Each file
 * under tests/browser opens one window, so each story of its buttons has its own.
 */

export type Said = { ok: true } | { ok: false; text: string };
export const OPEN: Extract<TaskBrowserFact, { state: "open" }> = {
  state: "open",
  site: "keys.example",
  url: "https://keys.example/tokens/new",
  title: "New access token",
  control: "captain",
  session: "run-1",
  generation: 1,
};

export const press = (name: string) => page.getByRole("button", { name, exact: true });

/** The window on the task's browser, whose computer shows what `there` holds at each read. */
export async function browserWindow(there: { shows: TaskBrowserFact }) {
  const home = subscribed(await seededHome());
  const bridge = fakeBridge(home);
  const detailOf = home["inf:tasks:detail"];
  if (typeof detailOf !== "function") throw new Error("The seeded home reads no task detail");
  bridge.answer("inf:tasks:detail", async (id) => ({
    ...(await detailOf(id)),
    browser: there.shows,
  }));
  const open = async () => {
    await openSize();
    await openWindow(bridge);
    const { useShellStore } = await import("../../src/renderer/src/app/store");
    useShellStore.getState().openBrowserView(TASK_ID);
    await expect.element(press(m.cardBrowserReload())).toBeVisible();
    await stageAtRest();
  };
  const board = home["inf:tasks:board"];
  if (!board || typeof board === "function") throw new Error("The seeded home read no board");
  /** Tells the window its tasks changed, so it reads the browser again. */
  const news = () => bridge.push("inf:tasks", board);
  const readings = () => bridge.requests("inf:tasks:detail").length;
  return { bridge, open, news, readings };
}
