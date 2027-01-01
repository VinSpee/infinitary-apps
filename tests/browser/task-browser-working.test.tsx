import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { deferred } from "../helpers/deferred";
import { browserWindow, OPEN, press, type Said } from "./taskBrowserWindow";

/**
 * From "when i use my macbook to control my first mate on mac mini and i'm on
 * a slow network, almost every action i take has a delay": a button of a
 * task's browser reads as working from the press, since only that browser can
 * say what comes of it (primitives/predicted-changes.md, "Classing a change").
 */

test("a move through the page's history reads as working until the newest one is answered, and says why it was not made", async () => {
  const { bridge, open, readings } = await browserWindow({ shows: OPEN });
  const answers = [deferred<Said>(), deferred<Said>()] as const;
  const moves = () =>
    bridge.requests("inf:browser:input").filter(([, input]) => input.kind === "go").length;
  bridge.answer("inf:browser:input", (_task, input) =>
    input.kind === "go" ? (answers[moves() - 1] ?? answers[1]).promise : { ok: true },
  );
  await open();
  const working = () => document.querySelector("[data-task-browser] [data-working]")?.textContent;
  expect(working()).toBeUndefined();

  await userEvent.click(press(m.cardBrowserReload()));
  await expect.poll(working).toBe(m.uiButtonPending());
  (press(m.cardBrowserBack()).element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(moves).toBe(2);

  // The older one's answer ends nothing while the newer one is out.
  const before = readings();
  answers[0].resolve({ ok: false, text: "The page is still loading." });
  // A refusal is said once the page it was refused on is read.
  await expect.poll(readings).toBeGreaterThan(before);
  await new Promise(requestAnimationFrame);
  expect(working()).toBe(m.uiButtonPending());
  await expect.element(page.getByText("The page is still loading.")).not.toBeInTheDocument();

  answers[1].resolve({ ok: false, text: "Going back would send the form again." });
  await expect.element(page.getByText("Going back would send the form again.")).toBeVisible();
  expect(working()).toBeUndefined();
});
