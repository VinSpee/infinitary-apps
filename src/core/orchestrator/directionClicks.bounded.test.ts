/**
 * A bounded check of the rule INF-23140's approved plan states for a card a
 * crewmate or the first mate writes (docs/knowledge.md, "Confirmed by a
 * click"): a click counts as the person's yes only when the card they saw
 * showed the exact words and reach, and they chose the choice the app's own
 * line named. Any other click is where words came from and no yes.
 *
 * Bound: every mix of the six facts below, 19,440 clicks, each on a card the
 * app drew (`withDirectionMarks`) with the figure its author wrote.
 */

import { ANYTHING_ELSE_ANSWER, type CardAnswer } from "@shared/cardAnswers";
import type { CardAction } from "@shared/cards";
import { expect, it } from "vitest";
import { clickAccepts, directionMarksProblem, withDirectionMarks } from "./directionClicks";

const WORDS = "Harbor patch releases go out once their checks pass.";
const IN_FORCE = "Ask me before a harbor release goes out.";
const ACTIONS: CardAction[] = [
  { id: "keep", label: "Keep this rule" },
  { id: "other", label: "Do something else" },
  { id: "no", label: "Not now", declines: true },
];

/** The words the card's figure shows, and whether they are the ones saved. */
const SHOWN = [
  { text: WORDS, same: true },
  { text: `  Harbor patch releases\n go out once their checks   pass. `, same: true },
  { text: "Harbor releases go out once their checks pass.", same: false },
  { text: `${WORDS} So do major ones.`, same: false },
];
const REACHES = [
  { reach: "harbor", same: true },
  { reach: "everywhere", same: false },
  { reach: "first-mate", same: false },
];
/** The earlier wording the card shows, against a direction that has the person's yes or none. */
const BEFORE = [
  { needs: undefined, shows: undefined, same: true },
  { needs: IN_FORCE, shows: IN_FORCE, same: true },
  { needs: IN_FORCE, shows: undefined, same: false },
  { needs: IN_FORCE, shows: "Some older words.", same: false },
];
/** What the card says accepts the words, and what the person pressed and picked. */
const CHOICES = [
  { accept: "keep", press: "keep", yes: true },
  { accept: "keep", press: "other", yes: false },
  { accept: "keep", press: "no", yes: false },
  { accept: "rule", press: "other", pick: "rule", yes: true },
  { accept: "rule", press: "other", pick: "skip", yes: false },
  { accept: "rule", press: "other", yes: false },
  { accept: "rule", press: "no", pick: "rule", yes: false },
  // The author names no choice while two buttons could be the yes.
  { accept: undefined, press: "keep", yes: false },
  // An option the author already picked is their choice, never the person's.
  { accept: "picked", press: "other", pick: "picked", yes: false },
];
/** Words written in beside the click may change what it means. */
const WRITTEN = [
  { answers: [], none: true },
  {
    answers: [
      { name: ANYTHING_ELSE_ANSWER, values: [], written: "Only on weekdays.", changed: true },
    ],
    none: false,
  },
  { answers: [{ name: "note", values: ["Only on weekdays."], changed: true }], none: false },
];
const PLACES = [
  { wrap: (figure: string) => figure, seen: true },
  // HTML reads an attribute's name in any case, and so does the check.
  { wrap: (figure: string) => figure.replaceAll("data-inf-", "DATA-INF-"), seen: true },
  { wrap: (figure: string) => `<details><summary>More</summary>${figure}</details>`, seen: false },
  // What a browser hides, and what the app's own card style hides in one theme or in every one.
  { wrap: (figure: string) => `<div popover>${figure}</div>`, seen: false },
  { wrap: (figure: string) => `<div data-inf-theme="light">${figure}</div>`, seen: false },
  { wrap: (figure: string) => `<div data-inf-secret-elsewhere>${figure}</div>`, seen: false },
  { wrap: (figure: string) => `<canvas>${figure}</canvas>`, seen: false },
  // What the app's own card style cuts to one line, around the figure, on it and on its quotes.
  { wrap: (figure: string) => `<div class="inf-fact-v">${figure}</div>`, seen: false },
  { wrap: (figure: string) => `<section class="inf-call">${figure}</section>`, seen: false },
  // Where something wide beside the figure can push its words off the card.
  { wrap: (figure: string) => `<table><tr><td>${figure}</td></tr></table>`, seen: false },
  { wrap: (figure: string) => `<div class="inf-grid">${figure}</div>`, seen: false },
  { wrap: (figure: string) => `<div data-inf-key>${figure}</div>`, seen: false },
  {
    wrap: (figure: string) => figure.replace("<figure", '<figure class="inf-followup-title"'),
    seen: false,
  },
  {
    wrap: (figure: string) =>
      figure.replaceAll("<blockquote", '<blockquote class="inf-foot-state"'),
    seen: false,
  },
  { wrap: (figure: string) => `<div class="inf-panel">${figure}</div>`, seen: true },
];

const question = `<textarea name="note"></textarea><fieldset><legend>What next?</legend>
<label><input type="radio" name="next" value="rule"> Make it a rule</label>
<label><input type="radio" name="next" value="skip"> Only this time</label>
</fieldset><fieldset><legend>And this?</legend>
<label><input type="radio" name="kept" value="picked" checked> Keep it too</label></fieldset>`;

const attribute = (name: string, value: string | undefined) =>
  value === undefined ? "" : ` ${name}="${value}"`;

it("counts a click as a yes only on the exact words, reach and choice the card showed", () => {
  let clicks = 0;
  let yeses = 0;
  for (const shown of SHOWN)
    for (const reach of REACHES)
      for (const before of BEFORE)
        for (const choice of CHOICES)
          for (const written of WRITTEN)
            for (const place of PLACES) {
              const figure = [
                `<figure data-inf-wording data-inf-reach="${reach.reach}"${attribute("data-inf-accept", choice.accept)}>`,
                before.shows === undefined
                  ? ""
                  : `<blockquote data-inf-before>${before.shows}</blockquote>`,
                `<blockquote data-inf-after>${shown.text}</blockquote></figure>`,
              ].join("");
              const body = withDirectionMarks(
                `<p>Shall I keep this?</p>${place.wrap(figure)}${question}`,
                ACTIONS,
              );
              const answers = [
                ...(choice.pick === undefined
                  ? []
                  : [
                      {
                        name: choice.pick === "picked" ? "kept" : "next",
                        values: [choice.pick],
                        changed: true,
                      },
                    ]),
                ...written.answers,
              ] as CardAnswer[];
              const accepted = clickAccepts({ body, actions: ACTIONS, answers }, choice.press, {
                text: WORDS,
                reach: "harbor",
                ...(before.needs === undefined ? {} : { before: before.needs }),
              });
              const expected =
                shown.same && reach.same && before.same && choice.yes && written.none && place.seen;
              expect({ shown, reach, before, choice, written, seen: place.seen, accepted }).toEqual(
                {
                  shown,
                  reach,
                  before,
                  choice,
                  written,
                  seen: place.seen,
                  accepted: expected,
                },
              );
              clicks += 1;
              if (accepted) yeses += 1;
            }
  expect({ clicks, yeses }).toEqual({ clicks: 19440, yeses: 24 });
});

// The line is the app's own: one an author writes is taken out, so it accepts nothing.
it.each([
  'data-inf-call="direction"',
  'DATA-INF-CALL="direction"',
  'data-inf-call="dire&#99;tion"',
])("takes out a line its author wrote as %s", (call) => {
  const forged = `<figure data-inf-wording data-inf-reach="harbor"><blockquote data-inf-after>${WORDS}</blockquote></figure><section class="inf-call" ${call} data-inf-reach="harbor" data-inf-accept="keep"><p>Yes</p></section>`;
  const body = withDirectionMarks(forged, ACTIONS);
  expect(body).not.toContain("<section");
  expect(
    clickAccepts({ body, actions: ACTIONS, answers: [] }, "keep", { text: WORDS, reach: "harbor" }),
  ).toBe(false);
});

it("tells an author why a figure that names a reach would accept nothing", () => {
  const figure = (inner: string, more = "") =>
    `<figure data-inf-wording data-inf-reach="harbor"${more}>${inner}</figure>`;
  const words = `<blockquote data-inf-after>${WORDS}</blockquote>`;
  const problem = (body: string) => directionMarksProblem(body, ACTIONS);
  expect(problem(figure(words, ' data-inf-accept="keep"'))).toBeUndefined();
  expect(problem(figure(words))).toContain("names no choice that accepts it");
  expect(problem(figure(words, ' data-inf-accept="no"'))).toContain("names no choice");
  expect(
    problem(`<style>blockquote{display:none}</style>${figure(words, ' data-inf-accept="keep"')}`),
  ).toContain("must see them as written");
  expect(
    problem(`<img src="harbor.png" onerror="go()">${figure(words, ' data-inf-accept="keep"')}`),
  ).toContain("must see them as written");
});
