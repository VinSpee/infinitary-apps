import { CREWMATE_WORDS } from "@shared/crewTranscript";
import * as m from "@shared/i18n/messages.generated";
import { beforeAll, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { CREWMATE_FILES_TASK as TASK_ID } from "../fixtures/crewmateTabFiles";
import { type FakeBridge, fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * A press that changes something shows at once (`primitives/predicted-changes.md`), a line to a
 * crewmate too when it is sent before the crewmate's transcript has been read, as a slow link
 * allows: it stands there marked Sending in the Crewmate tab and in the box docked beside the
 * task's browser page, once, whether the transcript then arrives with it or without it.
 */

const LINE = "Match the dark picture";
const SAID = "The toggle is in. Tell me if the Settings page needs anything else.";
const BEGAN = Date.UTC(2026, 10, 30, 17, 1);
type Answer = { ok: true } | { ok: false; text: string };

let bridge: FakeBridge;
let answer: (said: Answer) => void;
/** Answers the transcript's read under way, with these lines at its end. */
let read: (...added: string[]) => void;

const field = () => page.getByRole("textbox", { name: CREWMATE_WORDS.field });
const sending = () =>
  [...document.querySelectorAll("[data-crew-sending]")].map((mark) => mark.textContent);
const drawn = () =>
  [...document.querySelectorAll("[data-crew-log]")]
    .map((log) => log.textContent ?? "")
    .join()
    .split(LINE).length - 1;

beforeAll(async () => {
  const home = subscribed(await seededHome());
  bridge = fakeBridge(home);
  const detailOf = home["inf:tasks:detail"];
  if (typeof detailOf !== "function") throw new Error("The seeded home reads its task");
  bridge.answer(
    "inf:tasks:crewmate",
    () =>
      new Promise((resolve) => {
        read = (...added) =>
          resolve({
            taskId: TASK_ID,
            earlier: 0,
            revision: `${2 + added.length}`,
            lines: [
              {
                kind: "brief",
                id: "u0",
                at: BEGAN,
                text: "Goal: add a Theme toggle to Settings, Appearance.",
              },
              { kind: "said", id: "u1", at: BEGAN + 60_000, text: SAID },
              ...added.map((text, at) => ({
                kind: "sent" as const,
                id: `added-${at}`,
                at: Date.now(),
                from: "captain" as const,
                queued: false,
                text,
              })),
            ],
          });
      }),
  );
  // The task's browser shows a page someone else drives, so its crewmate's box docks beside it.
  bridge.answer("inf:tasks:detail", async (id) => ({
    ...(await detailOf(id)),
    browser: {
      state: "open",
      site: "localhost:5173",
      url: "http://localhost:5173/settings",
      title: "Settings",
    },
  }));
  bridge.answer(
    "inf:task:steer",
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  await openSize();
  await openWindow(bridge);
});

const shell = async () =>
  (await import("../../src/renderer/src/app/store")).useShellStore.getState();

beforeEach(async () => {
  // The dock's box closes with its page, so each case opens the tab on a transcript not read yet.
  (await shell()).openBrowserView(TASK_ID);
  await expect.poll(() => document.querySelector("[data-task-crewmate]")).toBeNull();
  await stageAtRest();
});

async function send(): Promise<void> {
  const sent = bridge.requests("inf:task:steer").length;
  await expect.element(field()).toBeVisible();
  await userEvent.fill(field(), LINE);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => bridge.requests("inf:task:steer").length).toBe(sent + 1);
  await expect.poll(sending).toEqual([m.phoneCommonSendingEllipsis()]);
  expect(drawn()).toBe(1);
  await expect.element(field()).toHaveValue("");
}

test("a line sent before the transcript is read stands once when the transcript comes with it", async () => {
  (await shell()).openCrewmateView(TASK_ID);
  await send();
  read(LINE);
  await expect.poll(sending).toEqual([]);
  expect(drawn()).toBe(1);
  answer({ ok: true });
  await expect.element(field()).not.toHaveAttribute("readonly");
  expect(drawn()).toBe(1);
});

test("a line sent before the transcript is read stays when it comes without the line, and a refusal gives its words back", async () => {
  (await shell()).openCrewmateView(TASK_ID);
  await send();
  read();
  await expect.element(page.getByText(SAID)).toBeVisible();
  expect(sending()).toEqual([m.phoneCommonSendingEllipsis()]);
  expect(drawn()).toBe(1);
  const why = "This task's crewmate has not started yet.";
  answer({ ok: false, text: why });
  await expect.element(page.getByRole("alert")).toHaveTextContent(why);
  await expect.element(field()).toHaveValue(LINE);
  expect(drawn()).toBe(0);
  await userEvent.fill(field(), "");
});

test("a line sent from the box beside the browser page, before the transcript is read, shows there", async () => {
  const cue = () => document.querySelector<HTMLElement>("[data-browser-crew-folded] button");
  await expect.poll(cue).not.toBeNull();
  await userEvent.click(cue() as HTMLElement);
  await expect.poll(() => document.querySelector("[data-browser-crew]")).not.toBeNull();
  await stageAtRest();
  await send();
  read(LINE);
  await expect.poll(sending).toEqual([]);
  answer({ ok: true });
  await expect.element(field()).not.toHaveAttribute("readonly");
});
