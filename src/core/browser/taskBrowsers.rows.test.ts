import { beforeAll, describe, expect, it } from "vitest";
import recorded from "../../../tests/fixtures/clickable-rows/reading.json";
import { madeUpKeys } from "../../../tests/helpers/madeUpKeys";
import { type FakePage, harness } from "../../../tests/helpers/taskBrowserStandIn";
import { hostNodes } from "../../../tests/helpers/typedNamesPage";
import { type BrowserNode, TEXT_SHOWN } from "./outline";

/**
 * A row a page makes clickable, as a crewmate uses it (docs/task-browser.md,
 * "Input actions"; outside issue #2065), over the host's reading of a real
 * page and the stand-in host. Where on a row the host clicks is
 * src/main/host/pageElements.bounded.test.ts's, and what the page then
 * receives is tests/e2e/task-browser-actions.spec.ts's.
 */

let flights: BrowserNode[];
beforeAll(async () => {
  flights = await hostNodes(recorded);
});

/** The page in a task's browser, once the captain held it and handed it back with `held`. */
async function opened(
  change: (nodes: BrowserNode[]) => BrowserNode[] = (all) => all,
  held = false,
) {
  const h = harness();
  const browser = h.browsers.forTask("t1");
  await browser.navigate({ url: "https://flights.example/oslo" });
  const page = h.pages[0] as FakePage;
  const handle = { session: h.browsers.session, generation: 1 };
  if (held) await h.browsers.takeControl("t1", handle);
  page.nodeList = change(flights);
  for (const { target } of page.nodeList)
    if (target !== undefined) page.boxes.set(target, { x: 10, y: 10, width: 60, height: 30 });
  if (held) await h.browsers.returnControl("t1", handle);
  const text = (await browser.inspect({ full: true })).text;
  const ref = (line: string) => {
    const found = text.split("\n").find((each) => each.trimStart().startsWith(line));
    return /\[(g\d+:e\d+)\]/.exec(found ?? "")?.[1] ?? `no ref on ${line}`;
  };
  return { ...h, browser, page, text, ref };
}

/** The page with other words in place of some of its own. */
const saying =
  (words: string, instead: string) =>
  (nodes: BrowserNode[]): BrowserNode[] =>
    nodes.map((node) => (node.name.trim() === words ? { ...node, name: instead } : node));

/** What the pointer did on the page. */
const pointer = (page: FakePage) =>
  page.effects.filter((each) => /^(clear|click|drag) /.test(each));

/** The browser's number for a piece of the page's text, for the row or cell it stands in, and for what holds that. */
function numbers(words: string): { text: number; row: number; around: number } {
  const text = flights.find((node) => node.role === "StaticText" && node.name.trim() === words);
  const over = (inner?: BrowserNode) =>
    flights.find((node) => inner && node.childIds.includes(inner.id));
  const row = over(text);
  const around = over(row);
  if (!text?.target || !row?.target || !around?.target)
    throw new Error(`the page does not say ${words}`);
  return { text: text.target, row: row.target, around: around.target };
}

describe("a row a page makes clickable", () => {
  it("is clicked where nothing in it is pressed instead, and a control in it at its middle", async () => {
    const { browser, page, ref } = await opened();
    const clicked = await browser.act({ action: "click", ref: ref('clickable "Noon $140"') });
    expect(clicked.text).toContain('Clicked clickable "Noon $140"');
    expect(pointer(page)).toEqual([`clear ${numbers("Noon $140").row}`, "click 40,25"]);
    page.effects.length = 0;
    await browser.act({ action: "click", ref: ref('button "Save noon"') });
    expect(pointer(page)).toEqual(["click 40,25"]);
  });

  it("is not clicked or dragged when it has no such place, and says what to use instead", async () => {
    const { browser, page, ref } = await opened();
    const row = ref('clickable "Noon $140"');
    for (const { target } of page.nodeList) if (target) page.covered.add(target);
    page.effects.length = 0;
    const refused = await browser.act({ action: "click", ref: row });
    expect(refused.text).toContain('Did not click clickable "Noon $140"');
    expect(refused.text).toContain("Use a ref inside it");
    expect(pointer(page)).toEqual([]);
    const kept = await browser.act({ action: "drag", ref: row, to: ref('button "Save noon"') });
    expect(kept.text).toContain("Did not drag");
    expect(kept.text).toContain("with a part to hold that nothing inside or over it covers");
    expect(pointer(page)).toEqual([]);
  });

  // Intent: the review of this fix: one listener may serve all of a table's rows, or of a menu's entries.
  it("has a ref of its own among others one listener serves, and so has each piece a search finds in it", async () => {
    const { browser, page, ref } = await opened();
    await browser.act({ action: "click", ref: ref('clickable "Bodø') });
    expect(pointer(page)).toEqual([`clear ${numbers("Bodø").around}`, "click 40,25"]);
    const answer = (await browser.inspect({ find: "paste" })).text;
    const piece = /^clickable "Copy Paste" \[(g\d+:e\d+)\]\n {2}text "Paste" \[(?!\1)(.+)\]$/m;
    page.effects.length = 0;
    await browser.act({ action: "click", ref: piece.exec(answer)?.[2] ?? "none" });
    expect(pointer(page)).toEqual([`clear ${numbers("Paste").text}`, "click 40,25"]);
  });

  // Intent: the outside request's review: "Every new ref carries the check's site."
  it("is never pressed around or inside a human check", async () => {
    const check = "https://challenges.cloudflare.com/turnstile";
    const { browser, page, text, ref } = await opened((nodes) => {
      const button = nodes.find((node) => node.name === "Save noon" && node.role === "button");
      const frame: BrowserNode = {
        ...(button as BrowserNode),
        role: "Iframe",
        name: "",
        childIds: ["inside"],
        frameUrl: check,
        clickable: "hand",
      };
      const inside: BrowserNode = {
        id: "inside",
        role: "generic",
        name: "",
        ignored: false,
        childIds: ["words"],
        properties: {},
        target: 2 ** 31 + 1,
        clickable: "hand",
      };
      const words = {
        ...inside,
        id: "words",
        role: "StaticText",
        name: "I am human",
        childIds: [],
        clickable: undefined,
      };
      const seats = { ...words, id: "seats", name: "Two seats", target: 2 ** 31 + 3 };
      return [
        ...nodes.map((node) => {
          if (node === button) return frame;
          const row = button && node.childIds.includes(button.id);
          return row ? { ...node, childIds: [...node.childIds, seats.id] } : node;
        }),
        inside,
        { ...words, target: 2 ** 31 + 2 },
        seats,
      ];
    });
    // The frame is never a row itself, and its words are none of the row's.
    expect(text).toContain("  frame from challenges.cloudflare.com: a human check");
    // A press on one piece of the row's words is a press on the row.
    const answer = (await browser.inspect({ find: "two seats" })).text;
    const piece = /^ {2}text "Two seats" \[(.+)\]$/m.exec(answer)?.[1] ?? "none";
    page.effects.length = 0;
    for (const named of [
      ref('clickable "Noon $140 Two seats"'),
      ref('clickable "I am human"'),
      piece,
    ])
      for (const action of [
        { action: "click", ref: named },
        { action: "hover", ref: named },
        { action: "drag", ref: named, to: ref('clickable "Morning') },
      ] as const)
        expect((await browser.act(action)).text).toContain(
          "is in a human check from challenges.cloudflare.com",
        );
    expect(page.effects).toEqual([]);
  });

  it("reads past its cut through its ref, a search and a wait", async () => {
    const tail = "and lands at noon";
    const words = `${"Morning ".repeat(TEXT_SHOWN / 8)}${tail}`;
    const { browser, text, ref } = await opened(saying("Morning", words));
    const line = text.split("\n").find((each) => each.startsWith('clickable "Morning')) ?? "";
    expect(line).toMatch(/\[g\d+:e\d+\] \(cut short\)$/);
    expect(line).not.toContain(tail);
    expect((await browser.inspect({ ref: ref('clickable "Morning') })).text).toContain(
      `${tail} $120`,
    );
    // The row's line and the line of the piece that says it.
    expect((await browser.inspect({ find: tail })).text).toContain("on 2 lines: 2, 3");
    expect((await browser.inspect({ waitFor: tail })).text).toContain("on 2 lines: 2, 3");
  });

  // Intent: INF-15396's report: a key folded into its row lost the ref a bring into Secrets needs.
  it("leaves a hidden key on a line of its own with its own ref, and in none of the row's words", async () => {
    const key = `github_pat_${madeUpKeys(2065)(35)}`;
    const { browser, text, ref } = await opened(saying("$120", key), true);
    expect(text).toMatch(
      /^clickable "Morning" \[(g\d+:e\d+)\]\n {2}text "\[key hidden\]" \[(?!\1)g\d+:e\d+\]$/m,
    );
    const whole = await browser.inspect({ ref: ref('clickable "Morning"') });
    expect(whole.text).toContain("Morning");
    for (const answer of [text, whole.text, (await browser.inspect({ find: "Morning" })).text])
      expect(answer).not.toContain(key);
  });

  // Intent: INF-15396's report: a page may listen for a row far above it, where nothing tells of it.
  it("gives a plain line a ref when a search finds it, and no other plain line one", async () => {
    const { browser, page, text } = await opened();
    expect(text).toMatch(/^text "Sold out"$/m);
    const found = (await browser.inspect({ find: "Sold out" })).text;
    const ref = /text "Sold out" \[(g\d+:e\d+)\]$/m.exec(found)?.[1];
    expect(found).toMatch(/text "\$12"$/m);
    await browser.act({ action: "click", ref: ref ?? "none" });
    expect(page.effects).toContain(`clear ${numbers("Sold out").text}`);
  });
});
