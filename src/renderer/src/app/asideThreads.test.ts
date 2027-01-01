import type { ThisMac } from "@shared/devices";
import { afterEach, expect, it, vi } from "vitest";
import { readAsideThreads } from "./asideThreads";
import { useShellStore } from "./store";
import { card, DECIDE, resetShell, settle, viewOfOlderHome } from "./storeTestKit";

/**
 * From "clicking a Tasks row whose card is put aside shows that card at the
 * press": the stage draws no body before its thread is read, so a window that
 * controls another computer has read it by then (docs/renderer.md).
 */

const NEAR: ThisMac = viewOfOlderHome.thisMac;
const LOST: ThisMac = { ...viewOfOlderHome.thisMac, contact: "lost" };
const SHOWN = card({ id: "shown", status: "ready", actions: DECIDE });
const ASIDE = card({ id: "aside", status: "ready", actions: DECIDE, minimized: true });
const LINE = { id: 1, cardId: "aside", who: "captain" as const, text: "Which one?", at: 5 };

const thread = vi.fn();
let stop = () => {};
const follow = (thisMac: ThisMac) => {
  vi.stubGlobal("window", { infinitary: { cards: { thread } } });
  useShellStore.setState({ thisMac });
  stop = readAsideThreads(useShellStore.getState, useShellStore.subscribe);
};

afterEach(() => {
  stop();
  thread.mockReset();
  vi.unstubAllGlobals();
  resetShell();
});

it("reads a put-aside card's thread once, before anything brings the card back", async () => {
  thread.mockResolvedValue({ cardId: "aside", messages: [LINE] });
  follow(NEAR);
  useShellStore.getState().applyCards([SHOWN, ASIDE]);
  await settle();
  useShellStore.getState().applyCards([SHOWN, { ...ASIDE }]);
  await settle();
  expect(thread.mock.calls).toEqual([["aside"]]);
  expect(useShellStore.getState().threads.aside).toEqual([LINE]);
  expect(useShellStore.getState().threadsLoaded.aside).toBe(true);
});

it("reads it again once the computer is back when the link lost the answer", async () => {
  thread.mockRejectedValueOnce(new Error("The link closed."));
  thread.mockResolvedValue({ cardId: "aside", messages: [LINE] });
  follow(NEAR);
  useShellStore.getState().applyCards([ASIDE]);
  useShellStore.setState({ thisMac: LOST });
  await settle();
  expect(useShellStore.getState().threadsLoaded.aside).toBeUndefined();
  expect(thread).toHaveBeenCalledTimes(1);
  useShellStore.setState({ thisMac: NEAR });
  await settle();
  expect(useShellStore.getState().threads.aside).toEqual([LINE]);
});

it("reads none ahead on the first mate's own computer, where a read takes no trip", async () => {
  follow({ role: "home", left: null });
  useShellStore.getState().applyCards([ASIDE]);
  await settle();
  expect(thread).not.toHaveBeenCalled();
});
