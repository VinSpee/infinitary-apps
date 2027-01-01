import type { KnowledgeDirectionChanged } from "@shared/knowledge";
import { type CaptainOverrides, type CitedChange, heardDirection } from "./captainOverrides";
import type { ActionAuthority } from "./turnSources";

/** The action's authority as a direction change's notice reads it (`ActionAuthority`). */
export type NoticeTurn = Pick<
  ActionAuthority,
  "canCreate" | "asked" | "typed" | "spoken" | "clicks"
>;

/** A direction change as `app_change` passes it, before the host saves it. */
export type NoticeChange = CitedChange & { op: string };

/**
 * What a direction change that cites no words of the captain's is told
 * first, when the turn carries some (INF-9366 finding 1, the captain's pick:
 * "Start a task now to build it"): what it saved is guidance and approves
 * nothing, and which click of this turn showed these exact words and would
 * make them the captain's yes. The change still saves on the first mate's
 * judgment (docs/knowledge.md, "Confirmed by a click"); the notice refuses
 * and decides nothing.
 *
 * Nothing when the change cites words, when it saved nothing because it
 * waits on the app's card, or when the turn carries no words: a turn woken
 * by a report or a schedule has none of the captain's to cite.
 */
export function unheardDirectionNotice(
  turn: NoticeTurn,
  change: NoticeChange & { from?: string; task?: string },
  overrides: Pick<CaptainOverrides, "directionWords">,
): ((saved: KnowledgeDirectionChanged) => string | undefined) | undefined {
  if (change.from !== undefined || change.task !== undefined) return undefined;
  if (change.op !== "add" && change.op !== "revise" && change.op !== "retire") return undefined;
  const clicks = turn.clicks.filter((click) => click.cardId);
  const words = turn.typed && turn.asked.join("\n").trim() !== "";
  if (!words && clicks.length === 0) return undefined;
  const carries = words
    ? turn.spoken
      ? NOTICE.spoken
      : NOTICE.typed
    : NOTICE.click(clicks.at(-1)?.card ?? "");
  // Read by the same rule a cited change meets, newest click first: only a
  // click on these exact words would make them a yes.
  const cite = clicks
    .map((click) => click.cardId)
    .reverse()
    .find((from) => {
      const heard = heardDirection(turn, { ...change, from }, overrides);
      return heard.ok && heard.clickedAt !== undefined;
    });
  return (saved) => {
    if (saved.waits || saved.unchanged || saved.direction.confirmed) return undefined;
    const id = `d:${saved.direction.id}`;
    const { revision } = saved.direction;
    return [
      NOTICE.notHeard(carries),
      ...(change.op === "retire"
        ? [NOTICE.retired(id)]
        : [NOTICE.saved(revision, id), cite ? NOTICE.cite(id, cite) : NOTICE.noCite]),
    ].join(" ");
  };
}

/** The notice's words, which only the first mate reads. */
// i18n-exempt: served to the first mate, never shown to a person
const NOTICE = {
  typed: "words the captain typed",
  spoken: "words the captain spoke on a call",
  click: (title: string) => `the captain's click on card "${title}"`,
  notHeard: (carries: string) =>
    `Not confirmed: this change cited no words of the captain's, though this turn carries ${carries}.`,
  saved: (revision: number, id: string) =>
    `Revision ${revision} of ${id} is guidance saved on your judgment alone: it approves nothing, and no crewmate can use it as the captain's yes.`,
  retired: (id: string) =>
    `${id}, guidance the captain never confirmed, is retired on your judgment alone; say so in your answer if they did not ask for it.`,
  cite: (id: string, from: string) =>
    `Their click on card "${from}" showed these exact words: revise ${id} again with the same text and from "${from}" to make them their yes.`,
  noCite:
    "No click of this turn's showed these exact words. If the captain stated this rule, revise it again with from naming where, and the app's card asks for their click; what they typed alone is no yes.",
};
