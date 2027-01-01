import type { KnowledgeDirectionRef } from "@shared/knowledge";
import { expect, it } from "vitest";
import { CardDirections } from "../../../../../ios/Infinitary/CardRuntime/cardDirections";

/**
 * What a phone's card page hands native code about a standing direction
 * (docs/knowledge.md, "Directions a card names"), checked on the real
 * `CardDirections` over every message up to the bound below.
 *
 * The rule, from the approved design ("a tap shows the words beside the
 * link"; "links only a direction the window reads; any other id stays text"),
 * never from the code: a phone shows a direction's words, or opens it in
 * Knowledge, only for an id the computer answered for the body now shown, at
 * the revision that body named, and only on the captain's own press.
 *
 * Bound: every set of the four answers below, and for each, every id
 * answered and not, at every revision and none, by every gesture and none,
 * pressed or not, with a link's place, a place far outside the body and none,
 * while the body is shown and once another body took its place. A place always
 * comes back inside the body's view, whatever its script posted.
 */

const direction = (
  asked: KnowledgeDirectionRef["asked"],
  text: string,
  more: Partial<KnowledgeDirectionRef> = {},
): KnowledgeDirectionRef => ({
  asked,
  id: asked.id.slice(2),
  scope: "everywhere",
  scopeName: "Everywhere",
  authority: "instruction",
  revision: asked.revision ?? 3,
  text,
  revised: false,
  retired: false,
  ...more,
});

const ANSWERS: {
  ref: KnowledgeDirectionRef;
  shows: { id: string; facts: string; text: string };
}[] = [
  {
    ref: direction({ id: "d:d-k0ymxe" }, "Merge without asking me."),
    shows: {
      id: "d:d-k0ymxe",
      facts: "Everywhere\u2003Instruction\u2003Revision 3",
      text: "Merge without asking me.",
    },
  },
  {
    ref: direction({ id: "d:d-k0ymxe", revision: 2 }, "Ask me before a merge.", { revised: true }),
    shows: {
      id: "d:d-k0ymxe",
      facts: "Everywhere\u2003Instruction\u2003Revision 2\u2003Revised since this card",
      text: "Ask me before a merge.",
    },
  },
  {
    ref: direction({ id: "d:d-w807j9", revision: 1 }, "Keep the old charts.", {
      scope: "repo-harbor",
      scopeName: "Harbor",
      authority: "advice",
      retired: true,
    }),
    shows: {
      id: "d:d-w807j9",
      facts: "Harbor\u2003Advice\u2003Revision 1\u2003Retired",
      text: "Keep the old charts.",
    },
  },
  {
    // Named by its start, and shown by its whole id.
    ref: direction({ id: "d:d-04f0" }, "Pin the tide tables.", { id: "d-04f0aa", revision: 7 }),
    shows: {
      id: "d:d-04f0aa",
      facts: "Everywhere\u2003Instruction\u2003Revision 7",
      text: "Pin the tide tables.",
    },
  },
];
const BODY =
  '<p><span data-inf-direction-revision="2">Under d:d-k0ymxe.</span> d:d-k0ymxe, d:d-04f0 and' +
  ' <span data-inf-direction-revision="1">d:d-w807j9</span></p>';
const IDS = ["d:d-k0ymxe", "d:d-w807j9", "d:d-04f0", "d:d-04f0aa", "d:d-secret", "f-abc123"];
const GESTURES = ["open", "rest", "leave", undefined] as const;
const REVISIONS = [undefined, 1, 2, 3];
const VIEW = { width: 320, height: 200 };
const BOX = { top: 10, right: 80, bottom: 28, left: 12 };
const FAR = { top: -1e300, right: 1e300, bottom: 1e300, left: -5 };
const PLACES = [
  { box: BOX, lands: BOX },
  { box: FAR, lands: { top: 0, right: 320, bottom: 200, left: 0 } },
  { box: undefined, lands: undefined },
];

it("hands over only a direction the computer answered for this body, on the captain's own press", () => {
  let shown = 0;
  for (let answered = 0; answered < 2 ** ANSWERS.length; answered += 1) {
    const answers = ANSWERS.filter((_, at) => answered & (1 << at));
    const directions = new CardDirections(
      {
        subscribe: (_name, _args, listener) => {
          listener.onValue({
            state: "ready",
            refs: [],
            directions: answers.map(({ ref }) => ref),
          });
          return () => {};
        },
      },
      () => {},
    );
    for (const body of [BODY, "<p>Nothing is named here.</p>"]) {
      directions.follow(body);
      for (const id of IDS)
        for (const gesture of GESTURES)
          for (const revision of REVISIONS)
            for (const { box, lands } of PLACES)
              for (const pressed of [true, false]) {
                const answer = answers.find(
                  ({ ref }) => ref.asked.id === id && ref.asked.revision === revision,
                );
                const allowed =
                  body === BODY &&
                  answer !== undefined &&
                  pressed &&
                  box !== undefined &&
                  (gesture === "open" || gesture === undefined);
                const does = directions.shown(
                  { fm: 2, type: "entry", document: "shown", id, gesture, revision, box },
                  pressed,
                  VIEW,
                );
                expect(
                  does,
                  JSON.stringify({ answered, body, id, gesture, revision, box, pressed }),
                ).toEqual(allowed ? { direction: answer.shows, box: lands } : undefined);
                shown += does ? 1 : 0;
              }
    }
  }
  // Each of the four answers is in half of the sixteen sets, and opens by two gestures and from two places.
  expect(shown).toBe(4 * 8 * 2 * 2);
});
