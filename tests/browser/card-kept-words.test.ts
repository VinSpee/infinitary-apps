import type { CardAnswer } from "@shared/cardAnswers";
import {
  CARD_ANSWER_TEXT_MAX,
  KEPT_WORDS_ANSWER,
  questionAnswers,
  SENT_WORDS_ANSWER,
  TYPED_QUESTION_ANSWER,
  TYPED_WORDS_ANSWER,
} from "@shared/cardAnswers";
import { cardKeptWords } from "@shared/i18n/messages.generated";
import { FRAME_BRIDGE_VERSION } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { scriptHash } from "@shared/share/shareFrame";
import { beforeEach, expect, test } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { cardStylesheet } from "../../src/renderer/src/cards/prototypeSrcdoc";

/**
 * Intent: outside request #3711. A card's author revised it while the person was typing, and words
 * in a question that was renamed, removed or never named went with the old version. The rule: every
 * word typed and not sent is, in the next version, in a field of the same question or shown as kept,
 * and is never in what a button or a reply sends.
 *
 * Each version goes through the real bridge, frame document and card stylesheet in a sandboxed
 * frame, as the desktop's and the phones' card pages draw it. The test plays the host: it keeps each
 * reading as the draft and hands it to the next version, as `src/renderer/src/app/draftSync.ts` and
 * the phones do.
 */

const FRAME = "kept-words";
const WORDS = "Lead with the pier repairs.\nThank Rosa & the crew for <b>the photos</b>.";

type Reading = { type: "answers"; seq?: number; of: number; answers: CardAnswer[] };

let draft: CardAnswer[] | null;
let readings: Reading[];
let ponged = false;
let frame: HTMLIFrameElement | undefined;
let stop: () => void = () => {};

beforeEach(() => {
  draft = null;
  readings = [];
});

const tell = (message: object) =>
  frame?.contentWindow?.postMessage({ fm: FRAME_BRIDGE_VERSION, ...message }, "*");

/** Draws a version of the card, filled from the draft so far. */
async function show(html: string, { past = false } = {}): Promise<void> {
  stop();
  const drawn = document.createElement("iframe");
  frame = drawn;
  drawn.name = FRAME;
  drawn.title = FRAME;
  drawn.setAttribute("sandbox", "allow-scripts");
  drawn.style.cssText = "width:600px;height:640px;border:0";
  let first: () => void = () => {};
  const read = new Promise<void>((done) => {
    first = done;
  });
  const hear = (event: MessageEvent) => {
    if (event.source !== drawn.contentWindow) return;
    const data = event.data as Reading | { type: "ready"; document: unknown } | { type: "pong" };
    if (data.type === "ready") {
      tell({ type: "initialize", document: data.document });
      tell({ type: "form", fill: draft, readOnly: past });
    } else if (data.type === "answers") {
      readings.push(data);
      draft = data.answers;
      first();
    } else if (data.type === "pong") ponged = true;
  };
  addEventListener("message", hear);
  stop = () => removeEventListener("message", hear);
  const scripts = [...html.matchAll(/<script>(.*?)<\/script>/gs)].map((found) => found[1] ?? "");
  drawn.srcdoc = buildFrameDocument({
    csp: frameCsp(await Promise.all(scripts.map(scriptHash))),
    theme: "dark",
    style: cardStylesheet(),
    html,
  });
  document.body.replaceChildren(drawn);
  await read;
}

function inFrame<T>(read: string): Promise<T> {
  return commands.evaluateInFrame(FRAME, read) as Promise<T>;
}

/** What a control holds after the person leaves `text` in it, heard by the host. */
async function enter(selector: string, text: string): Promise<void> {
  const before = readings.length;
  await inFrame(`() => {
    var control = document.querySelector(${JSON.stringify(selector)});
    if (control.type === "radio" || control.type === "checkbox") control.click();
    else {
      control.value = ${JSON.stringify(text)};
      control.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }`);
  await expect.poll(() => readings.length).toBeGreaterThan(before);
}

/** The reading a button or a reply asks for. */
async function collected(): Promise<Reading> {
  tell({ type: "collect", seq: 7 });
  await expect.poll(() => readings.some((reading) => reading.seq === 7)).toBe(true);
  const sent = readings.find((reading) => reading.seq === 7) as Reading;
  // A draft with the kept words in it follows at once, ahead of the answer to a later ask.
  ponged = false;
  tell({ type: "ping", seq: 8 });
  await expect.poll(() => ponged).toBe(true);
  readings = readings.filter((reading) => reading.seq === undefined);
  return sent;
}

type Seen = { kept: string[]; fields: string[] };
/** The words a person sees on the version: kept ones, and those in a field. */
const seen = () =>
  inFrame<Seen>(`() => ({
    kept: [...document.querySelectorAll("[data-inf-kept-words] [data-inf-copy]")].map((block) => block.innerText),
    fields: [...document.querySelectorAll("textarea, input:not([type=radio], [type=checkbox], [type=hidden], [type=range])")].filter((field) => field.getClientRects().length > 0).map((field) => field.value),
  })`);

const writeIn = (name: string, type: "radio" | "checkbox" = "radio") =>
  `<fieldset><legend>Which one?</legend><label><input type="${type}" name="${name}" value="a"> A</label><label><input type="${type}" name="${name}" value="other" data-inf-write-in> Something else</label></fieldset>`;
const select = (name: string) =>
  `<label>Which one? <select name="${name}"><option value="">Choose</option><option value="a">A</option><option value="other" data-inf-write-in>Something else</option></select></label>`;

/** Every way a card takes the person's own words, and how they leave some there. */
const TAKES: Record<string, { html: string; type: (text: string) => Promise<void> }> = {
  textarea: {
    html: '<textarea name="q"></textarea>',
    type: (text) => enter("textarea[name=q]", text),
  },
  input: { html: '<input name="q">', type: (text) => enter("input[name=q]", text) },
  prefilled: {
    html: '<textarea name="q">The author’s own start</textarea>',
    type: (text) => enter("textarea[name=q]", text),
  },
  unnamed: { html: "<textarea></textarea>", type: (text) => enter("textarea", text) },
  "a radio's Something else": {
    html: writeIn("q"),
    type: async (text) => {
      await enter("[data-inf-write-in]", "");
      await enter("[data-inf-write-in-field]", text);
    },
  },
  "a checkbox's Something else": {
    html: writeIn("q", "checkbox"),
    type: async (text) => {
      await enter("[data-inf-write-in]", "");
      await enter("[data-inf-write-in-field]", text);
    },
  },
  "a select's Something else": {
    html: select("q"),
    type: async (text) => {
      await inFrame(
        `() => { var box = document.querySelector("select"); box.value = "other"; box.dispatchEvent(new Event("input", { bubbles: true })); }`,
      );
      await enter("[data-inf-write-in-field]", text);
    },
  },
  "a Something else past its limit": {
    html: writeIn("q"),
    type: async (text) => {
      await enter("[data-inf-write-in]", "");
      await enter("[data-inf-write-in-field]", text);
    },
  },
  "a Something else no longer picked": {
    html: writeIn("q", "checkbox"),
    type: async (text) => {
      await enter("[data-inf-write-in]", "");
      await enter("[data-inf-write-in-field]", text);
      await enter("[data-inf-write-in]", "");
    },
  },
};
const LONG = `${"Keep it short and warm. ".repeat(30)}End.`;

/** What the next version may hold where the question was. */
const NEXT: Record<string, string> = {
  nothing: "",
  "the same name as a textarea": '<textarea name="q"></textarea>',
  "the same name as a one-line field": '<input name="q">',
  "the same name as a number": '<input type="number" name="q">',
  "the same name disabled": '<textarea name="q" disabled></textarea>',
  "the same name as a slider": '<input type="range" name="q">',
  "the same name hidden": '<input type="hidden" name="q" value="set">',
  "the same name as options with Something else": writeIn("q"),
  "the same name as a select with Something else": select("q"),
  "the same name as options alone":
    '<fieldset data-inf-options-only><legend>Which?</legend><label><input type="radio" name="q" value="a"> A</label></fieldset>',
  "another name": '<textarea name="r"></textarea>',
  "a field with no name": "<textarea></textarea>",
};

const CASES = Object.keys(TAKES).flatMap((from) => Object.keys(NEXT).map((to) => [from, to]));

test.each(CASES)("words in %s, then %s: held or kept, and never sent as kept", async (from, to) => {
  const [take, next] = [TAKES[from], NEXT[to]] as [(typeof TAKES)[string], string];
  const over = from === "a Something else past its limit";
  const text = from === "input" ? "Lead with the pier repairs." : over ? LONG : WORDS;
  await show(`<p>One question.</p>${take.html}`);
  await take.type(text);
  await show(`<p>Asked anew.</p>${next}`);
  // Words under a row not picked wait in its field, as they do before any revision.
  if (from === "a Something else no longer picked" && next.includes("data-inf-write-in")) {
    expect(await seen()).toEqual({ kept: [], fields: [] });
    await inFrame(`() => {
      var row = document.querySelector("[data-inf-write-in]");
      if (row.tagName !== "OPTION") return row.click();
      row.selected = true;
      row.parentElement.dispatchEvent(new Event("input", { bubbles: true }));
    }`);
  }
  const now = await seen();
  expect([...now.kept, ...now.fields]).toContain(text);
  expect(now.kept.length).toBeLessThanOrEqual(1);

  // A button sends what the version's own fields hold and nothing kept.
  const sent = await collected();
  expect(sent.answers).toEqual(questionAnswers(sent.answers));
  const inField = now.fields.includes(text);
  expect(JSON.stringify(sent.answers).includes(JSON.stringify(text).slice(1, -1))).toBe(
    inField && to !== "a field with no name" && !(over && next.includes("data-inf-write-in")),
  );

  // One more version with no field at all, past the reading the button took.
  await show("<p>Nothing left to ask.</p>");
  // A one-line field that held them without their line break holds words of its own.
  const flat = text.replace("\n", "");
  expect((await seen()).kept.toSorted()).toEqual(
    [...new Set([text, ...now.fields.filter((held) => held === flat)])].toSorted(),
  );
});

test("a field that keeps its name holds its words, and nothing is drawn beside it", async () => {
  await show('<textarea name="q"></textarea>');
  await enter("textarea", WORDS);
  await show('<p>Reworded.</p><textarea name="q"></textarea>');
  expect(await seen()).toEqual({ kept: [], fields: [WORDS] });
});

test("words a field holds again leave the kept ones", async () => {
  await show('<textarea name="q"></textarea>');
  await enter("textarea", WORDS);
  const home = draft ?? [];
  await show('<textarea name="r"></textarea>');
  expect((await seen()).kept).toEqual([WORDS]);
  // The home keeps the dropped question's own answer beside the newer reading (`CardDrafts.of`).
  draft = [...(draft ?? []), ...home.filter((answer) => answer.name === "q")];
  await show('<textarea name="q"></textarea>');
  expect(await seen()).toEqual({ kept: [], fields: [WORDS] });
});

test("words a reply already took are not kept, and ones typed after it are", async () => {
  await show('<textarea name="q"></textarea><textarea name="r"></textarea>');
  await enter("[name=q]", "Send the first draft");
  await enter("[name=r]", "Sent, then changed");
  // As `CardDrafts.replied` tells every window (src/core/orchestrator/cardDrafts.ts).
  tell({
    type: "fill",
    answers: [
      {
        name: `${SENT_WORDS_ANSWER}q`,
        values: [],
        labels: ["Send the first draft"],
        changed: true,
      },
      { name: `${SENT_WORDS_ANSWER}r`, values: [], labels: ["Sent, then"], changed: true },
    ],
  });
  await enter("[name=r]", "Sent, then changed again");
  await show("<p>Settled.</p>");
  expect((await seen()).kept).toEqual(["Sent, then changed again"]);
});

test("kept words copied into another field and sent with a reply are not kept again", async () => {
  await show('<textarea name="q"></textarea>');
  await enter("textarea", WORDS);
  await show('<input name="r">');
  expect((await seen()).kept).toEqual([WORDS]);
  // A one-line field takes them without their line break, and the home marks what it took.
  const taken = WORDS.replace("\n", "");
  tell({
    type: "fill",
    answers: [{ name: `${SENT_WORDS_ANSWER}r`, values: [], labels: [taken], changed: true }],
  });
  await enter("[name=r]", taken);
  await show("<p>Settled.</p>");
  expect((await seen()).kept).toEqual([]);
});

const HIDDEN = '<input type="hidden" name="look" value="{}">';
const previewed = (event: string, set: string) =>
  `<input id="title">${set.includes("look") ? HIDDEN : ""}<script>var title = document.getElementById("title"); title.addEventListener(${JSON.stringify(event)}, function () { ${set} });</script>`;
const STAGES = 'inf.stage("shown", { style: { title: title.value } });';
const HIDES =
  'document.querySelector("[name=look]").value = JSON.stringify({ title: title.value });';

/** A preview that shows its setting again, as a version the author reworded draws it. */
const RESTORES = `<label>Title <input id="title"></label><script>
  var title = document.getElementById("title");
  var stage = function () { inf.stage("shown", { title: title.value }, function (held) { title.value = held.title; stage(); }); };
  title.addEventListener("input", stage);
  stage();
</script>`;

test.each([
  ["stages and takes back", RESTORES],
  ["puts in a hidden field", previewed("input", HIDES)],
])(
  "a preview's text that it %s is a setting while the version has it, and kept words once it is gone",
  async (_, preview) => {
    await show(preview);
    await enter("#title", "Harbour");
    await enter("#title", "Harbour news");
    await expect
      .poll(() => draft?.some((a) => a.values.some((value) => value.includes("Harbour news"))))
      .toBe(true);
    await show(preview);
    expect((await seen()).kept).toEqual([]);
    // The preview went two versions on, with the setting that held the words.
    await show("<p>Settled.</p>");
    expect((await seen()).kept).toEqual(["Harbour news"]);
  },
);

test("a preview's words changed in a later version are the only ones shown once it is gone", async () => {
  await show(RESTORES);
  await enter("#title", "Harbour news");
  await show(`<p>Reworded.</p><input>${RESTORES}`);
  expect(await seen()).toEqual({ kept: [], fields: ["", "Harbour news"] });
  await enter("#title", "Harbour news in June");
  await show("<p>Settled.</p>");
  expect((await seen()).kept).toEqual(["Harbour news in June"]);
  // The preview came back: its own field holds the words, and they are kept again when it goes.
  draft = [
    ...(draft ?? []),
    { name: "shown", values: ['{"title":"Harbour news in June"}'], changed: true, json: true },
  ];
  await show(RESTORES);
  expect(await seen()).toEqual({ kept: [], fields: ["Harbour news in June"] });
  await show("<p>Settled.</p>");
  expect((await seen()).kept).toEqual(["Harbour news in June"]);
});

test.each([
  ["a version whose preview has no such setting", '<input id="title">'],
  ["a preview that starts its setting over", previewed("input", STAGES)],
])("a preview's words show on %s", async (_, next) => {
  await show(previewed("input", STAGES));
  await enter("#title", "Harbour news");
  await show(next);
  expect((await seen()).kept).toEqual(["Harbour news"]);
});

/** A preview that never shows its hidden setting again in its own field. */
const FORGETS = previewed("input", HIDES);

test("words a preview's setting holds outlive ones typed later in another field at their place", async () => {
  await show(FORGETS);
  await enter("#title", "Harbour news");
  await show(`<input id="other">${FORGETS}`);
  expect(await seen()).toEqual({ kept: [], fields: ["", ""] });
  await enter("#other", "The regatta");
  await show("<p>Settled.</p>");
  expect((await seen()).kept.toSorted()).toEqual(["Harbour news", "The regatta"]);
});

const holding = (value: string) => `<input type="hidden" name="look" value='${value}'>`;
test.each([
  ["a sentence", "3", "3 days is fine", ["3"]],
  ["a date", "2026", "2026-12-31", ["2026"]],
  ["a date inside one", "2026", '{"when":"2026-12-31"}', ["2026"]],
  ["the number and its unit", "3", '{"size":"3px"}', []],
])("a typed number beside a setting that holds %s", async (_, typed, value, kept) => {
  const version = `<input id="count">${holding(value)}`;
  await show(version);
  await enter("#count", typed);
  await show(version);
  expect((await seen()).kept).toEqual(kept);
});

test.each([
  ["a sentence", "3", "3 days is fine", ["3"]],
  ["a date", "2026", "2026-12-31", ["2026"]],
  ["another number", "3.0", "3", ["3.0"]],
  ["a setting with a date in it", "2026", '{"when":"2026-12-31"}', ["2026"]],
  ["a setting with the number and its unit", "3", '{"size":"3px"}', []],
  ["a setting that is the words alone", "Harbour news", '"Harbour news"', []],
])("a typed text after a reply that sent %s", async (_, typed, taken, kept) => {
  await show('<input name="q">');
  await enter("[name=q]", typed);
  tell({
    type: "fill",
    answers: [{ name: `${SENT_WORDS_ANSWER}r`, values: [], labels: [taken], changed: true }],
  });
  await expect.poll(() => draft?.some((a) => a.name === `${SENT_WORDS_ANSWER}r`)).toBe(true);
  await show("<p>Settled.</p>");
  expect((await seen()).kept).toEqual(kept);
});

test("words in a preview's field staged under its own name are kept once it is gone", async () => {
  await show(
    `<input name="title"><script>var field = document.querySelector("input"); field.addEventListener("input", function () { inf.stage("title", field.value); });</script>`,
  );
  await enter("input", "Harbour news");
  await show("<p>Settled.</p>");
  expect((await seen()).kept).toEqual(["Harbour news"]);
});

test("a preview's words a reply took in its setting are not kept, nor left for the author to be told of", async () => {
  await show(RESTORES);
  await enter("#title", "Harbour news");
  const waiting = () => draft?.filter((a) => a.changed && a.name.startsWith(TYPED_WORDS_ANSWER));
  expect(waiting()).toHaveLength(1);
  tell({
    type: "fill",
    answers: [
      {
        name: `${SENT_WORDS_ANSWER}shown`,
        values: [],
        labels: ['{"title":"Harbour news"}'],
        changed: true,
      },
    ],
  });
  await expect.poll(waiting).toEqual([]);
  await show("<p>Settled.</p>");
  expect((await seen()).kept).toEqual([]);
});

test("a preview's text no setting holds yet is kept, beside a setting it already staged", async () => {
  await show(previewed("change", STAGES) + '<script>inf.stage("zoom", 3);</script>');
  await enter("#title", "Harbour news");
  await show("<p>Settled.</p>");
  expect((await seen()).kept).toEqual(["Harbour news"]);
});

test("a value the page set is never shown as words", async () => {
  await show(
    '<input type="hidden" name="level" value="1"><input type="range" name="size"><input name="note">',
  );
  await enter("[name=level]", '{"zoom":3}');
  await enter("[name=size]", "80");
  await enter("[name=note]", "Wider, please");
  await show("<p>Settled.</p>");
  expect((await seen()).kept).toEqual(["Wider, please"]);
});

test("words under a row not picked, or past its limit, are kept whole once the row is gone", async () => {
  const long = "Keep it short and warm. ".repeat(30).trim();
  await show(writeIn("q") + writeIn("r"));
  await enter("[name=q][data-inf-write-in]", "");
  await enter("fieldset:nth-of-type(1) [data-inf-write-in-field]", long);
  await enter("[name=r][data-inf-write-in]", "");
  await enter("fieldset:nth-of-type(2) [data-inf-write-in-field]", "Maybe both");
  await enter("[name=r][value=a]", "");
  await show("<p>Settled.</p>");
  expect((await seen()).kept.toSorted()).toEqual([long, "Maybe both"].toSorted());
});

test("words typed in an earlier version show on the next, twice over, once each", async () => {
  await show('<textarea name="q"></textarea>');
  await enter("textarea", WORDS);
  await show('<textarea name="r"></textarea>');
  await enter("textarea", "The regatta");
  await show("<p>Settled.</p>");
  await show("<p>Settled again.</p>");
  expect((await seen()).kept.toSorted()).toEqual([WORDS, "The regatta"].toSorted());
});

test("words emptied before the revision are gone", async () => {
  await show("<textarea></textarea>");
  await enter("textarea", "Never mind");
  await enter("textarea", "");
  await show("<p>Settled.</p>");
  expect((await seen()).kept).toEqual([]);
});

test("words longer than one entry may hold stay whole", async () => {
  const long = `${"Every tide table since March. ".repeat(700)}End.`;
  expect(long.length).toBeGreaterThan(CARD_ANSWER_TEXT_MAX);
  await show("<textarea></textarea>");
  await enter("textarea", long);
  await show("<p>Settled.</p>");
  expect((await seen()).kept).toEqual([long]);
  for (const label of draft?.flatMap((answer) => answer.labels ?? []) ?? [])
    expect(label.length).toBeLessThanOrEqual(CARD_ANSWER_TEXT_MAX);
});

test("another window's kept words show at once, and its answer to a newer version does not", async () => {
  await show('<textarea name="q"></textarea>');
  tell({
    type: "fill",
    answers: [
      {
        name: `${KEPT_WORDS_ANSWER}abc-9`,
        values: [],
        labels: ["From the other window"],
        changed: true,
      },
      { name: "newer", values: ["Still typing th"], changed: true },
      { name: `${TYPED_QUESTION_ANSWER}newer`, values: [], changed: true },
    ],
  });
  await expect.poll(async () => (await seen()).kept).toEqual(["From the other window"]);
});

test("a kept text reads in its own block under its heading, and its Copy copies it exactly", async () => {
  await show('<textarea name="q"></textarea>');
  await enter("textarea", WORDS);
  await show("<p>Settled.</p>");
  expect(
    await inFrame(`() => {
      var kept = document.querySelector("[data-inf-kept-words]");
      return document.getElementById(kept.getAttribute("aria-labelledby")).innerText;
    }`),
  ).toBe(cardKeptWords());
  await commands.clickInFrame(FRAME, "[data-inf-kept-words] [data-inf-copy-button]", {
    x: 0.5,
    y: 0.5,
  });
  const field = document.createElement("textarea");
  document.body.append(field);
  field.focus();
  await userEvent.paste();
  await expect.poll(() => field.value).toBe(WORDS);
});
