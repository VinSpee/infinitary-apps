import * as m from "@shared/i18n/messages.generated";
import type { TaskBrowserFact } from "@shared/taskBrowser";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { browserWindow, OPEN, press } from "./taskBrowserWindow";

/**
 * From the approved plan for "almost every action i take has a delay" on a
 * slow network: a refused press says why. News of the page it was refused on
 * can reach the window after the refusal, and must not take the words away.
 */

test("a refusal stays through the late news of the page it was refused on, and goes with the next page", async () => {
  const at = (path: string) => ({ ...OPEN, url: `https://keys.example/${path}` });
  const there: { shows: TaskBrowserFact } = { shows: at("next") };
  const { bridge, open, news } = await browserWindow(there);
  const refusal = "Reloading would send the form again.";
  bridge.answer("inf:browser:input", (_task, input) =>
    input.kind === "go" ? { ok: false, text: refusal } : { ok: true },
  );
  await open();
  const address = () => document.querySelector("[data-task-browser]")?.textContent;
  await expect.poll(address).toContain("/next");

  // The page moved there, and this window has not heard of it as Reload is refused.
  there.shows = at("kept");
  await userEvent.click(press(m.cardBrowserReload()));
  await expect.element(page.getByText(refusal)).toBeVisible();
  expect(address()).toContain("/next");

  news();
  await expect.poll(address).toContain("/kept");
  await new Promise(requestAnimationFrame);
  await expect.element(page.getByText(refusal)).toBeVisible();

  there.shows = at("after");
  news();
  await expect.poll(address).toContain("/after");
  await expect.element(page.getByText(refusal)).not.toBeInTheDocument();
});
