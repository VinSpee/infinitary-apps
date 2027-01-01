import { createHash } from "node:crypto";
import {
  cardWordsMark,
  englishOf,
  type Said,
  type SaidPart,
  said,
  saidMark,
  saidPart,
} from "@shared/i18n/said";
import type { KnowledgeDirectionRow } from "@shared/knowledge";
import { EVERYWHERE_SCOPE, PRIVATE_SCOPE } from "../knowledge/access";
import { escapeCardText } from "./cardText";

/** A direction that waits on the person's click, with what it asks. */
export type WaitingDirection = KnowledgeDirectionRow & {
  waiting: NonNullable<KnowledgeDirectionRow["waiting"]>;
};

/** The checkbox group on a card that asks about several rules at once. */
export const DIRECTION_TICKS = "directions";
/** The one card the rules kept from before confirmation share (`directionsUpgrade.ts`). */
export const UPGRADE_CARD_ID = "app-directions-before";

export type DirectionOffer = {
  title: Said;
  accept: Said;
  decline: Said;
  danger: boolean;
  /** Each rule takes its own tick; a lone one takes only the press. */
  ticks: boolean;
  body: string;
  /** Digest of every fact the card says; a press whose facts differ saves nothing. */
  stands: string;
};

/** Where a direction applies, in the person's words. */
export function reachSaid(scope: string, name: string): SaidPart {
  if (scope === EVERYWHERE_SCOPE) return saidPart("knowledgeDirectionReachEverywhere");
  if (scope === PRIVATE_SCOPE) return saidPart("knowledgeDirectionReachFirstMate");
  return saidPart("knowledgeDirectionReachProject", { project: name });
}

const line = (fact: Said) => saidMark(fact, "p");
const muted = (fact: Said) => saidMark(fact, "p", 'class="inf-muted"');
const quote = (text: string) =>
  `<blockquote style="white-space:pre-wrap">${escapeCardText(text)}</blockquote>`;

function reachLine(row: { scope: string; scopeName: string }): Said {
  return said("knowledgeDirectionCardReach", { reach: reachSaid(row.scope, row.scopeName) });
}

function untilLine(until: KnowledgeDirectionRow["until"]): Said[] {
  return until ? [said("knowledgeDirectionCardUntil", { task: until.key })] : [];
}

function confirmBody(rows: readonly WaitingDirection[], earlier: boolean): string {
  const facts = (row: WaitingDirection) => [reachLine(row), ...untilLine(row.until)].map(muted);
  if (rows.length === 1 && rows[0])
    return [
      line(
        said(earlier ? "knowledgeDirectionCardEarlierOne" : "knowledgeDirectionCardConfirmLead"),
      ),
      quote(rows[0].text),
      ...facts(rows[0]),
    ].join("");
  return [
    line(
      said(earlier ? "knowledgeDirectionCardEarlierLead" : "knowledgeDirectionCardConfirmLeadMany"),
    ),
    "<fieldset>",
    saidMark(said("knowledgeDirectionCardTickLegend"), "legend"),
    ...rows.map(
      (row) =>
        `<div><label><input type="checkbox" name="${DIRECTION_TICKS}" value="d:${escapeCardText(row.id)}"> <span style="white-space:pre-wrap">${escapeCardText(row.text)}</span></label>${facts(row).join("")}</div>`,
    ),
    "</fieldset>",
  ].join("");
}

function changeBody(row: WaitingDirection): string {
  const { waiting } = row;
  const text = waiting.text ?? row.text;
  const to = {
    scope: waiting.scope ?? row.scope,
    scopeName: waiting.scope === undefined ? row.scopeName : (waiting.scopeName ?? waiting.scope),
  };
  const wording =
    text === row.text
      ? quote(row.text)
      : `<figure data-inf-wording><blockquote data-inf-before>${escapeCardText(row.text)}</blockquote><blockquote data-inf-after>${escapeCardText(text)}</blockquote></figure>`;
  const reach =
    to.scope === row.scope
      ? [reachLine(row)]
      : [
          said("knowledgeDirectionCardReachNow", { reach: reachSaid(row.scope, row.scopeName) }),
          said("knowledgeDirectionCardReachNext", { reach: reachSaid(to.scope, to.scopeName) }),
        ];
  const until =
    waiting.until === undefined && row.until
      ? [said("knowledgeDirectionCardUntilDropped", { task: row.until.key })]
      : untilLine(waiting.until);
  return [
    line(
      said(
        row.paused === undefined
          ? "knowledgeDirectionCardChangeLead"
          : "knowledgeDirectionCardChangePausedLead",
      ),
    ),
    wording,
    ...[...reach, ...until].map(muted),
  ].join("");
}

/** The change a waiting direction's card would make, in the words its buttons and title say it with. */
function kindWords(kind: WaitingDirection["waiting"]["kind"], many: boolean) {
  switch (kind) {
    case "confirm":
      return many
        ? {
            title: said("knowledgeDirectionCardConfirmTitleMany"),
            accept: said("knowledgeDirectionCardConfirmYesMany"),
            decline: said("knowledgeDirectionCardConfirmNoMany"),
          }
        : {
            title: said("knowledgeDirectionCardConfirmTitle"),
            accept: said("knowledgeDirectionCardConfirmYes"),
            decline: said("knowledgeDirectionCardConfirmNo"),
          };
    case "change":
      return {
        title: said("knowledgeDirectionCardChangeTitle"),
        accept: said("knowledgeDirectionCardChangeYes"),
        decline: said("knowledgeDirectionCardKeep"),
      };
    case "retire":
      return {
        title: said("knowledgeDirectionCardRetireTitle"),
        accept: said("knowledgeDirectionCardRetireYes"),
        decline: said("knowledgeDirectionCardKeep"),
      };
    case "resume":
      return {
        title: said("knowledgeDirectionCardResumeTitle"),
        accept: said("knowledgeDirectionCardResumeYes"),
        decline: said("knowledgeDirectionCardResumeNo"),
      };
  }
}

/**
 * The card that asks the person about these directions, as they stand now.
 * The one owner of its words and of what a press must find unchanged: the
 * drawing, the check before the card closes and the check in the change's
 * own step all read it. `rows` share one card and one kind of ask.
 */
export function directionOffer(
  card: string,
  rows: readonly [WaitingDirection, ...WaitingDirection[]],
): DirectionOffer {
  const [row] = rows;
  const { kind } = row.waiting;
  const ticks = kind === "confirm" && rows.length > 1;
  const words = kindWords(kind, ticks);
  const facts = rows.map((each) => [
    each.id,
    each.revision,
    each.text,
    each.scope,
    each.until?.taskId ?? null,
    each.paused ?? null,
    each.waiting.kind,
    each.waiting.text ?? null,
    each.waiting.scope ?? null,
    each.waiting.until?.taskId ?? null,
  ]);
  const paused = row.paused !== undefined;
  const body =
    kind === "confirm"
      ? confirmBody(rows, card === UPGRADE_CARD_ID)
      : kind === "change"
        ? changeBody(row)
        : [
            line(
              said(
                kind === "resume"
                  ? "knowledgeDirectionCardResumeLead"
                  : paused
                    ? "knowledgeDirectionCardRetirePausedLead"
                    : "knowledgeDirectionCardRetireLead",
              ),
            ),
            quote(row.text),
            muted(reachLine(row)),
          ].join("");
  return {
    ...words,
    danger: kind === "retire",
    ticks,
    body: [
      cardWordsMark([words.title, words.accept, words.decline]),
      body,
      ...(kind === "confirm"
        ? []
        : [
            `<details>${saidMark(said("knowledgeDirectionCardWhy"), "summary")}<p>${escapeCardText(row.waiting.reason)}</p></details>`,
          ]),
    ].join(""),
    stands: createHash("sha256")
      .update(JSON.stringify([card, facts]))
      .digest("hex")
      .slice(0, 16),
  };
}

export const englishTitle = (offer: DirectionOffer): string => englishOf(offer.title);
