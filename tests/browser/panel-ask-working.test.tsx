import { expect, test } from "vitest";
import { deferred } from "../helpers/deferred";
import { inPage, notesDrawn } from "./notesPages";

/**
 * From "when i use my macbook to control my first mate on mac mini and i'm on
 * a slow network, almost every action i take has a delay": a press inside a
 * panel that asks its background work marks the panel's header as working
 * until the answer, and an ask no press led to marks nothing
 * (primitives/predicted-changes.md, "Classing a change").
 */
test("a panel's header reads as working from a press that asks its work, never from the panel's own timer", async () => {
  const { bridge, first } = await notesDrawn((mount) => mount, {
    server: { actions: ["count"], background: [] },
  });
  // Which frame Chromium holds focus in, which the window asks once a panel says it was pressed.
  bridge.answer("inf:frames:focused", () =>
    document.activeElement instanceof HTMLIFrameElement ? document.activeElement.name : null,
  );
  const answers = [deferred<void>(), deferred<void>()] as const;
  const asked = () => bridge.requests("inf:plugins:invoke").length;
  bridge.answer("inf:plugins:invoke", async () => {
    await answers[asked() - 1]?.promise;
    return { ok: true, result: null };
  });
  const working = () =>
    document.querySelector('[data-side-panel="notes"] [data-side-panel-running]') !== null;
  const asks = (id: number, pressed: boolean) =>
    inPage(
      first,
      `() => {
        ${pressed ? 'say({ type: "pressed", document: "page" });' : ""}
        say({ type: "request", id: ${id}, verb: "action", action: "server.invoke", value: { action: "count" } });
      }`,
    );

  await asks(1, false);
  await expect.poll(asked).toBe(1);
  await new Promise(requestAnimationFrame);
  expect(working()).toBe(false);
  answers[0].resolve();

  await asks(2, true);
  await expect.poll(asked).toBe(2);
  await expect.poll(working).toBe(true);
  answers[1].resolve();
  await expect.poll(working).toBe(false);
}, 30_000);
