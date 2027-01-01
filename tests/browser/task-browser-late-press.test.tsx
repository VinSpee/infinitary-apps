import * as m from "@shared/i18n/messages.generated";
import { stopViewWords, type TaskBrowserFact } from "@shared/taskBrowser";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { deferred } from "../helpers/deferred";
import { browserWindow, OPEN, press, type Said } from "./taskBrowserWindow";

/**
 * From the approved plan for "almost every action i take has a delay" on a
 * slow network: a refused press says why. A press on a browser that had
 * already stopped there is answered by why it stopped, whether the window
 * hears of the stop before the refusal or after it.
 */

test("a press refused by a browser that had stopped leaves why it stopped, and Open again's own refusal stays", async () => {
  const stopped: Extract<TaskBrowserFact, { state: "stopped" }> = {
    state: "stopped",
    site: OPEN.site,
    url: OPEN.url,
    stopped: "idle",
    at: 1,
    session: OPEN.session,
    generation: OPEN.generation,
  };
  const there: { shows: TaskBrowserFact } = { shows: OPEN };
  const { bridge, open, news, readings } = await browserWindow(there);
  let answer = deferred<Said>();
  const moves = () =>
    bridge.requests("inf:browser:input").filter(([, input]) => input.kind === "go").length;
  bridge.answer("inf:browser:input", (_task, input) =>
    input.kind === "go" ? answer.promise : { ok: true },
  );
  const notReopened = "Every browser here is in use.";
  bridge.answer("inf:browser:reopen", { ok: false, text: notReopened });
  await open();
  const stoppedView = () => document.querySelector("[data-task-browser] [data-browser-stopped]");
  const readAgain = async (by: () => void) => {
    const before = readings();
    by();
    await expect.poll(readings).toBeGreaterThan(before);
    await new Promise(requestAnimationFrame);
  };
  const refuse = () =>
    readAgain(() =>
      answer.resolve({ ok: false, text: "You do not have control of this browser." }),
    );

  for (const heard of ["after", "before"] as const) {
    there.shows = OPEN;
    news();
    await expect.element(press(m.cardBrowserReload())).toBeVisible();
    answer = deferred<Said>();
    const before = moves();
    await userEvent.click(press(m.cardBrowserReload()));
    await expect.poll(moves).toBe(before + 1);
    there.shows = stopped;
    if (heard === "after") await refuse();
    news();
    await expect.poll(stoppedView).not.toBeNull();
    if (heard === "before") await refuse();
    await expect
      .element(page.getByText(stopViewWords(stopped).lead), {
        message: `the stop was heard ${heard} the refusal`,
      })
      .toBeVisible();
  }

  await userEvent.click(press(m.cardBrowserOpenAgain()));
  await expect.element(page.getByText(notReopened)).toBeVisible();
  await readAgain(news);
  await expect.element(page.getByText(notReopened)).toBeVisible();
});
