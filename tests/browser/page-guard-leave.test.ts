import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import type { GuardLeaveCase, GuardLeaveReading, GuardLeaveWay } from "../helpers/browserProvided";

/**
 * A task page's leave question is never drawn (docs/task-browser.md, "A
 * page's dialog"): Chrome on a Mac raises the page's window to draw it, which
 * took the person's typing (outside issue #1925).
 *
 * The rule, checked in a real Chromium page through `pageGuardLeaves`
 * (tests/helpers/pageGuardLeaves.ts) for every way to ask, alone and, but for
 * the last few, beside every other in both orders, in a page written once or
 * written again over itself: Chromium never raises the question, the page's own handlers run as
 * they do with no guard, and the host is told exactly when Chromium would
 * have asked.
 */

const WAYS: GuardLeaveWay[] = [
  "listener",
  "return value",
  "browser's own call",
  "name as an object",
  "property",
  "body property",
  "tag",
  "tag set later",
  "body not in the page",
  "frameset",
  "listener from a removed frame",
  "property from a removed frame",
  "wrapped listener from a removed frame",
  "frame",
];

/** Ways that end like one above, for a frame read early or removed later, or a window the page opened. */
const ALONE: GuardLeaveWay[] = [
  "tag in a frame read before it loads",
  "listener from a frame removed later",
  "property from a frame removed later",
  "listener from a window closed later",
  "listener from a closed window",
  "listener from an open window",
  "property from an open window",
];

function everyPage(): GuardLeaveCase[] {
  const alone = [...WAYS, ...ALONE].map((way) => [way]);
  const pairs = WAYS.flatMap((first) =>
    WAYS.filter((second) => second !== first).map((second) => [first, second]),
  );
  return [
    ...(["once", "opened again", "written again"] as const).flatMap((written) =>
      [true, false].flatMap((touched) => alone.map((ways) => ({ ways, written, touched }))),
    ),
    ...(["once", "opened again"] as const).flatMap((written) =>
      pairs.map((ways) => ({ ways, written, touched: true })),
    ),
  ];
}

const named = ({ case: { ways, written, touched }, ...read }: GuardLeaveReading): string =>
  `${ways.join(" then ")}, written ${written}, ${touched ? "" : "never "}touched: ${JSON.stringify(read)}`;

// Two browsers of its own, each loading every page, four at a time.
test("no page's leave question is drawn, and its own leave code runs as it would have", async () => {
  const pages = everyPage();
  const [plain, guarded] = await Promise.all(
    [false, true].map((guarded) => commands.pageGuardLeaves(guarded, pages)),
  );
  if (!plain || !guarded) throw new Error("no readings");
  // Each page does ask: with no guard, Chromium draws the question for every page a person touched.
  expect(plain.filter((reading) => reading.drawn !== reading.case.touched).map(named)).toEqual([]);

  expect(guarded.filter((reading) => reading.drawn).map(named)).toEqual([]);
  const wrong = guarded.filter(
    (reading, at) =>
      reading.told !== plain[at]?.drawn || String(reading.ran) !== String(plain[at]?.ran),
  );
  expect(wrong.map(named)).toEqual([]);
}, 60_000);

// A guard hands another window's guard its calls through a function a page can
// find too. Read once, as the browser reads a call's arguments, these ask for
// a key's listener and for no handler.
test("the guard's own calls take a page's leave handler no way around the guard", async () => {
  const ways = ["the guard's listener, read twice", "the guard's property, read twice"] as const;
  const readings = await commands.pageGuardLeaves(
    true,
    ways.map((way) => ({ ways: [way], written: "once", touched: true })),
  );
  expect(readings.map(({ case: _, ...read }) => read)).toEqual(
    ways.map(() => ({
      ran: ["a listener through the guard's calls"],
      drawn: false,
      told: false,
      listeners: 0,
    })),
  );
});

// With any listener for leaving, Chromium waits for the page's answer, so a
// page whose script never ends could no longer be left.
test("a page that never asks gets no listener for leaving", async () => {
  const [reading] = await commands.pageGuardLeaves(true, [
    { ways: [], written: "once", touched: true },
  ]);
  expect(reading?.listeners).toBe(0);
});
