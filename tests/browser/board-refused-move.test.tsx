import type { PanelTasks } from "@shared/personal/contracts";
import type { TaskBoard } from "@shared/tasks";
import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { presentBoard } from "../../src/shared/taskWaiting";
import { mountBoard, readBoard, unmountBoard } from "./boardCard";
import { shown } from "./devicesTab";
import { seededHome } from "./freshHome";

// The panel's build reads its stylesheet as text (src/panels/stylesheet.d.ts);
// `mountBoard` lays the page out from the same file.
vi.mock("../../src/panels/now/board.css", () => ({ default: "" }));

/**
 * "A press that was not made says so where it was made" (primitives/predicted-changes.md, "Failure
 * and recovery"): a move can be refused, or cancelled while the board still asks about it, because
 * another window started the task, and the tile's own moves, to Queued while it starts and on to
 * Working, then took the reason's place.
 */

const TITLE = "Haul the anchor";

afterEach(unmountBoard);

const boardOf = async (lane: "backlog" | "queued" | "working") =>
  presentBoard((await seededHome({ title: TITLE, lane }))["inf:tasks:board"] as TaskBoard, []);
const line = () => document.querySelector("[data-board-live]")?.textContent;
const tile = () => document.querySelector('[data-board-tile="moved"]');

const LANE_NAMES = { queued: "Queued", working: "Working" };

/** Puts the board up with the task in Backlog and asks to queue it, up to the question. */
async function askToQueue(run?: PanelTasks["run"]) {
  const waiting = await boardOf("backlog");
  const readings = { queued: await boardOf("queued"), working: await boardOf("working") };
  const key = waiting.tasks.find((task) => task.title === TITLE)?.key;
  mountBoard(waiting, { run });
  await userEvent.click(await shown('[data-board-more="moved"] button'));
  await userEvent.click(await shown('[data-menu-item="queue"]'));
  await shown('[data-board-confirm-act="go"] button');
  return { key, readings };
}

/** The tile stands in the lane with focus on it, and the board's line reads so. */
async function standsIn(lane: "backlog" | "queued" | "working", words: string) {
  await expect.poll(() => tile()?.getAttribute("data-board-lane")).toBe(lane);
  await expect.poll(line).toBe(words);
  await expect.poll(() => document.activeElement === tile()).toBe(true);
}

test("a refused move keeps its reason through every move the tile then makes", async () => {
  let why = "";
  const { key, readings } = await askToQueue(async () => ({ ok: false, text: why }));
  why = `Cannot move ${key}: it has already started.`;
  await userEvent.click(await shown('[data-board-confirm-act="go"] button'));
  await standsIn("backlog", why);
  for (const lane of ["queued", "working"] as const) {
    readBoard(readings[lane]);
    await standsIn(lane, `${why} ${key} moved to ${LANE_NAMES[lane]}.`);
  }
});

test("a move cancelled because its task changed keeps saying so as the tile moves on", async () => {
  const { key, readings } = await askToQueue();
  const why = `${key} changed, so the move was cancelled. Nothing was written.`;
  readBoard(readings.queued);
  await standsIn("queued", why);
  readBoard(readings.working);
  await standsIn("working", `${why} ${key} moved to Working.`);
});
