import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { box, openOverlay, TITLES } from "./overlayMessage";
import { stageAtRest } from "./stack";

/**
 * A choice on the overlay's last card, closed on another computer first (the
 * review of outside issue #2901's fix): the home's list without the card comes
 * before the refusal, so what the press carried goes to the overlay's message
 * box, which is only of use while the panel is up. The words' own way there is
 * refusedPress.test.ts's; a file alone is carried here, since the box counts
 * as empty with only that in it.
 */

const PLAN = "berth-plan.pdf";

test("a late choice on the last card keeps the overlay up until its file is back in the message box, and says why", async () => {
  const bridge = await openOverlay(TITLES.slice(0, 1), null);
  let refuse = () => {};
  bridge.answer(
    "inf:cards:act",
    () =>
      new Promise<never>((_resolve, reject) => {
        refuse = () => reject(new Error(m.cardPressedClosed()));
      }),
  );
  const card = page.getByRole("region", { name: TITLES[0], exact: true });
  await expect.element(card).toBeVisible();
  await stageAtRest();

  const field = card.element().querySelector<HTMLElement>("textarea");
  if (!field) throw new Error("The card has no field to drop on");
  const dropped = new DataTransfer();
  dropped.items.add(new File(["%PDF-1.4"], PLAN, { type: "application/pdf" }));
  for (const type of ["dragenter", "dragover", "drop"])
    field.dispatchEvent(
      new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dropped }),
    );
  await expect.element(card).toHaveTextContent(PLAN);

  await userEvent.click(page.getByRole("button", { name: "Approve", exact: true }));
  await expect.poll(() => bridge.requests("inf:cards:act").length).toBe(1);

  // Section: the home's list without the card lands before the answer.
  bridge.answer("inf:cards:list", []);
  bridge.push("inf:cards", []);
  await expect.poll(() => document.querySelector("[data-overlay-message-alone]")).not.toBeNull();
  await stageAtRest();
  expect(bridge.requests("inf:overlay:hide")).toEqual([]);
  // Keys meant for the app behind are no words that would hold the panel up.
  expect(document.activeElement).not.toBe(box());

  // Section: the refusal gives the file back to a box the person can still see.
  refuse();
  const message = document.querySelector<HTMLElement>("[data-overlay-message]");
  await expect.poll(() => message?.innerText).toContain(PLAN);
  expect(message?.innerText).toContain(m.cardPressedClosed());
  await expect.poll(() => document.activeElement).toBe(box());
  await stageAtRest();
  expect(bridge.requests("inf:overlay:hide")).toEqual([]);
});
