import { expect, test } from "vitest";
import { commands } from "vitest/browser";

/**
 * The journeys' key press (`pressKey`, tests/e2e/windowKeys.ts) on a button
 * that is marked off (`aria-disabled`): the button takes focus and drops a
 * press, so Enter and Space wait until it comes on. A journey lost its press
 * on Secrets' Clear now this way: the line the button sits in is drawn
 * before the copy's own reply arrives, and the button is off until then.
 */
test.each(["Enter", "Space"])("%s waits until a marked-off button comes on", async (key) => {
  expect(await commands.keyOnMarkedOff(key, { comesOn: true })).toEqual({
    heard: "on",
    presses: 1,
  });
});

test("a press made while the button is off on purpose, and a key that only moves, go at once", async () => {
  expect(await commands.keyOnMarkedOff("Enter", { whileOff: true })).toEqual({
    heard: "off",
    presses: 0,
  });
  expect(await commands.keyOnMarkedOff("Tab")).toEqual({ heard: "off", presses: 0 });
});
