import { CREWMATE_WORDS } from "@shared/crewTranscript";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { CREWMATE_FILES_TASK as TASK_ID } from "../fixtures/crewmateTabFiles";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * A task keeps one draft and one send, whichever of its boxes is on screen, the Crewmate tab's or
 * the one docked beside the task's browser page: a line still leaving from one box cannot leave
 * again from the other. The line shows in the transcript, marked Sending, from the press, and a
 * refusal comes back to both with its words, pictures, files and reason, so the box the captain
 * returns to never offers a second copy of a line already sent (`primitives/predicted-changes.md`).
 */

const NOTES = "# Settings, Appearance\n\n- The Theme row sits under Layout.\n";

/** A real PNG: a small window drawn on a canvas, as a screenshot the captain would hand over. */
async function screenshotPng(): Promise<Uint8Array<ArrayBuffer>> {
  const canvas = new OffscreenCanvas(320, 200);
  const draw = canvas.getContext("2d");
  if (!draw) throw new Error("No canvas to draw the picture on");
  draw.fillStyle = "#14161c";
  draw.fillRect(0, 0, 320, 200);
  draw.fillStyle = "#3b82f6";
  draw.fillRect(24, 24, 120, 28);
  return new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
}

test("a line still leaving holds the one send in the Crewmate tab and the browser dock, and a refusal comes back to both whole", async () => {
  const home = subscribed(await seededHome());
  const bridge = fakeBridge(home);
  const png = await screenshotPng();
  bridge.answer("inf:files:choose", () => [
    { kind: "image", name: "settings-dark.png", mimeType: "image/png", data: png },
    { kind: "text", name: "notes.md", data: new TextEncoder().encode(NOTES) },
  ]);
  // The task's browser shows a page someone else drives, so its crewmate's box docks beside it.
  const detailOf = home["inf:tasks:detail"];
  if (typeof detailOf !== "function") throw new Error("The seeded home reads no task detail");
  bridge.answer("inf:tasks:detail", async (id) => ({
    ...(await detailOf(id)),
    browser: {
      state: "open",
      site: "localhost:5173",
      url: "http://localhost:5173/settings",
      title: "Settings",
    },
  }));
  let release: (answer: { ok: false; text: string }) => void = () => {};
  bridge.answer(
    "inf:task:steer",
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await openSize();
  await openWindow(bridge);
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openCrewmateView(TASK_ID);
  const tab = () => document.querySelector<HTMLElement>("[data-task-crewmate] .fm-crew-box");
  const dock = () => document.querySelector<HTMLElement>("[data-browser-crew] .fm-crew-box");
  const field = page.getByRole("textbox", { name: CREWMATE_WORDS.field });
  await expect.element(field).toBeVisible();
  await stageAtRest();
  const pictures = (box: HTMLElement | null) =>
    box?.querySelectorAll("[data-card-reply-picture]").length ?? 0;
  const fileChips = (box: HTMLElement | null) =>
    box?.querySelectorAll("[data-crew-files] > :not([data-card-reply-picture])").length ?? 0;
  const steers = () => bridge.requests("inf:task:steer");

  await userEvent.click(page.getByRole("button", { name: m.cardCrewmateAddFiles() }));
  await expect.poll(() => fileChips(tab())).toBe(1);
  await userEvent.fill(field, "Match this picture");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => steers().length).toBe(1);

  // While the line is leaving, the same task's box beside its browser page holds it too.
  useShellStore.getState().openBrowserView(TASK_ID);
  const cue = () => document.querySelector<HTMLElement>("[data-browser-crew-folded] button");
  await expect.poll(cue).not.toBeNull();
  await userEvent.click(cue() as HTMLElement);
  await expect.poll(dock).not.toBeNull();
  await stageAtRest();
  const docked = page.getByRole("textbox", { name: CREWMATE_WORDS.field });
  const leaving = () =>
    [...document.querySelectorAll("[data-browser-crew] [data-crew-sending]")].map(
      (mark) => mark.textContent,
    );
  await expect.poll(leaving).toEqual([m.phoneCommonSendingEllipsis()]);
  await expect.element(docked).toHaveValue("");
  expect(pictures(dock())).toBe(0);
  expect(fileChips(dock())).toBe(0);
  // A second line written in the other box is neither taken nor sent while the first is still leaving.
  await userEvent.click(docked);
  await userEvent.keyboard("Use the dark one{Enter}");
  await expect.element(docked).toHaveValue("");
  expect(steers()).toHaveLength(1);
  await expect.element(docked).toHaveAttribute("readonly");
  await expect.element(page.getByRole("button", { name: m.cardCrewmateAddFiles() })).toBeDisabled();

  const why = "This task's crewmate has not started yet.";
  release({ ok: false, text: why });
  await expect.element(page.getByRole("alert")).toHaveTextContent(why);
  await expect.element(docked).toHaveValue("Match this picture");
  expect(pictures(dock())).toBe(1);
  expect(fileChips(dock())).toBe(1);
  expect(leaving()).toEqual([]);

  // Back on the Crewmate tab the refused line waits whole, with its reason.
  useShellStore.getState().openCrewmateView(TASK_ID);
  await expect.poll(tab).not.toBeNull();
  await expect.element(page.getByRole("alert")).toHaveTextContent(why);
  await expect.element(field).toHaveValue("Match this picture");
  expect(pictures(tab())).toBe(1);
  expect(fileChips(tab())).toBe(1);
  expect(steers()).toHaveLength(1);
});
