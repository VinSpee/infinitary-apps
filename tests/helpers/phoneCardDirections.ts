import type { Core } from "@core/index";
import { clearPhoneCards } from "./phoneCrewCards";

/**
 * The cards-directions part's side of the test home (docs/knowledge.md, "Directions a card names"). The captain:
 * "unify them to just render the direction as a link", and for the phones the plan's answer that a tap "Shows the words
 * beside the link, with Open in Knowledge". A first mate card names two standing directions the test home's real core
 * keeps, one with line breaks and one too long for a popover, and an id nothing answers to. Its own script writes which
 * control the keyboard reached, so a journey reads Tab's progress from the page itself; a tap writes nothing.
 *
 * The test home starts with no panel library, so its computer serves no Knowledge panel until `direction-card-panel`
 * builds one.
 */
const SHORT = {
  id: "d-harbor1",
  text: "Do not publish a Harbor release until I approve its release card.\nA fix for a stopped person may go out first.",
};
const LONG = {
  id: "d-tides22",
  text: [
    "Read the tide table before you book a survey:",
    ...Array.from(
      { length: 40 },
      (_, line) =>
        `${line + 1}. Station ${line + 1} floods early in spring, so leave an hour either side.`,
    ),
    "Ask me when two stations disagree.",
  ].join("\n"),
};
const UNKNOWN = "d-zzzzzz";
const TITLE = "Harbor's release is ready to read";

export function phoneCardDirectionControls(core: Core, library: () => Promise<unknown>) {
  const { cards } = core.services.supervisor;
  const keep = ({ id, text }: { id: string; text: string }) =>
    core.dispatch("inf:knowledge:direction:set", [
      { op: "add", id, text, scope: "everywhere", reason: "The captain said so on a card." },
    ]);
  const steps: Record<string, () => Promise<unknown>> = {
    async "POST direction-card"() {
      await keep(SHORT);
      await keep(LONG);
      await clearPhoneCards(core);
      core.services.supervisor.addFirstmateCard({
        id: "phone-directions",
        title: TITLE,
        body:
          `<p>This release waits for you under your direction d:${SHORT.id}.</p>` +
          `<p>Its survey followed d:${LONG.id}, and d:${UNKNOWN} names nothing kept here.</p>` +
          // Written with no `d:`, so the line that names the focused link never becomes a link itself. It always takes its
          // room: on iPhone, a line that appears on focus reached XCTest only after the next Tab had left the link. Focus that
          // leaves the link blanks it, so a journey never reads a link the keyboard has passed.
          "<p data-at>&nbsp;</p>" +
          "<script>var at = document.querySelector('[data-at]');" +
          "['pointerdown', 'focusout'].forEach(function (left) {" +
          "addEventListener(left, function () { at.textContent = '\u00a0'; }); });" +
          "addEventListener('focusin', function (event) {" +
          "at.textContent = event.target.matches(':focus-visible')" +
          " ? 'focused: ' + event.target.getAttribute('aria-label').replace('d:', '') : '\u00a0';" +
          "});</script>",
        actions: [{ id: "seen", label: "Got it", default: true }],
      });
      cards.closeOut({ kind: "firstmate" }, "turn-end");
      cards.flushBroadcast();
      return {
        title: TITLE,
        short: `d:${SHORT.id}`,
        shortWords: SHORT.text,
        long: `d:${LONG.id}`,
        longWords: LONG.text,
        unknown: `d:${UNKNOWN}`,
      };
    },
    async "POST direction-card-panel"() {
      await library();
      // The computer reads which panels it serves again when knowledge changes.
      await keep({ id: "d-charts3", text: "Keep last year's charts." });
      return { ok: true };
    },
    /** The first mate closes its card and the captain puts it away, then it comes back as a past card, as the Cards row shows it. */
    async "POST direction-card-past"() {
      const card = (await core.dispatch("inf:cards:list", [])).find(({ title }) => title === TITLE);
      if (!card) throw new Error("The direction card was never put up");
      cards.close(card.id, { kind: "firstmate" });
      // A card the captain has seen stays up as Ended until they put it away.
      await core.dispatch("inf:cards:close", [card.id]);
      await core.dispatch("inf:cards:show-past", [card.id]);
      return { ok: true };
    },
  };
  return {
    /** The test home's request for each step, as `POST <name>`; another request answers nothing. */
    command: (request: string): Promise<unknown> | undefined => steps[request]?.(),
  };
}
