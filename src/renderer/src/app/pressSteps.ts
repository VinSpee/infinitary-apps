import type { ChangeOutcome } from "@shared/changePresses";

/**
 * The one step every press ledger of the window takes
 * (primitives/predicted-changes.md): the one of cards, messages and tasks
 * (./pressLedger.ts) and each saved view's (../settings/settingSave.ts). Pure. What a press draws, which
 * presses wait for each other and what shows one was made are its ledger's
 * own rules, handed in.
 */
export type HeldPress = {
  /** Unique in its ledger. */
  id: number;
  /** `waiting` is drawn and not sent: ./pressWait.ts alone ends it, whatever a list shows. */
  state: "waiting" | "sent" | "accepted" | "lost";
  /** Accepted, and waited long enough with nothing showing it: it goes once the earlier ones on its target have. */
  due?: true;
  /** Its ledger's count of readings as it was accepted or its answer was lost. */
  answeredAt?: number;
  /**
   * The home has shown one more line on its target, with a later press waiting there: it is drawn no
   * more, and stays until its answer says whether that line was its own or the later one's.
   */
  counted?: true;
};

/** How a press ended. */
export type PressEnd =
  /** The home shows it. */
  | "held"
  /** What it stood on changed or went, so there is nothing left to say. */
  | "void"
  /** Accepted, and nothing came to show it. */
  | "waited"
  /** The home refused it. */
  | "refused"
  /** Its answer was lost, and a reading since does not show it. */
  | "unconfirmed"
  /** It waited, and was sent: the request's own press is drawn in its place. */
  | "sent"
  /** It waited, and the captain took it back. */
  | "undone"
  /** It waited, and can no longer be sent. */
  | "dropped";

export type StepEvent<P> =
  | { kind: "pressed"; presses: readonly P[] }
  | { kind: "settled"; id: number; outcome: ChangeOutcome; readings: number }
  | { kind: "waited"; id: number }
  | { kind: "released"; id: number; end: "sent" | "undone" | "dropped" }
  | { kind: "heard" };

/** What one ledger knows of its presses, over the home's word as it stands at this step. */
export type PressRules<P> = {
  /** Presses on one target settle in the order made. */
  targetOf: (press: P) => string;
  evidenceOf: (press: P) => "holds" | "lacks" | "void";
  /**
   * What a reading asked for since a lost press's answer went says came of it,
   * where no evidence has: how it ended, or by which reading it was made, so it
   * waits as an accepted one does. Nothing while no such reading speaks for it.
   */
  sinceLost: (press: P, presses: readonly P[]) => PressEnd | { shownBy: number } | undefined;
  /** Whether a lost press is let go at once, since its sender makes it again by itself. */
  letsGo?: (press: P) => boolean;
  /** The presses once one has ended; just the others by default. */
  without?: (presses: readonly P[], gone: P, end: PressEnd) => P[];
  /** For a ledger with presses that join a list whose lines are only counted, so one more may be a later press's. */
  lines?: {
    isLine: (press: P) => boolean;
    /** Whether the line counted for a press is its own, or a later one's; nothing while neither is told. */
    ownLine: (press: P, presses: readonly P[]) => "held" | "unconfirmed" | undefined;
  };
};

/** One thing that happened, and the presses it ended. */
export function stepPresses<P extends HeldPress>(
  before: readonly P[],
  event: StepEvent<P>,
  rules: PressRules<P>,
): { presses: readonly P[]; ended: { press: P; end: PressEnd }[] } {
  const without = rules.without ?? ((presses, gone) => presses.filter((press) => press !== gone));
  let presses = before;
  const ended: { press: P; end: PressEnd }[] = [];
  const drop = (press: P, end: PressEnd) => {
    presses = without(presses, press, end);
    ended.push({ press, end });
  };
  /** The line counted for it was its own, so the later ones stand where they are. */
  const forget = (press: P) => {
    presses = presses.filter((other) => other !== press);
    ended.push({ press, end: "void" });
  };
  const change = (id: number, next: (press: P) => P) => {
    presses = presses.map((press) => (press.id === id ? next(press) : press));
  };
  if (event.kind === "pressed") presses = [...presses, ...event.presses];
  else if (event.kind === "waited")
    change(event.id, (press) => (press.state === "accepted" ? { ...press, due: true } : press));
  else if (event.kind === "released") {
    const press = presses.find((entry) => entry.id === event.id);
    if (press?.state === "waiting") drop(press, event.end);
  } else if (event.kind === "settled") {
    const press = presses.find((entry) => entry.id === event.id);
    if (press?.counted && event.outcome === "accepted") forget(press);
    else if (press?.state === "sent") {
      if (event.outcome === "refused" || (event.outcome === "lost" && rules.letsGo?.(press)))
        drop(press, "refused");
      else {
        const state = event.outcome;
        change(event.id, (entry) => ({ ...entry, state, answeredAt: event.readings }));
      }
    }
  }
  const endOf = (press: P): PressEnd | { shownBy: number } | undefined => {
    if (press.state === "waiting") return undefined;
    const evidence = rules.evidenceOf(press);
    if (evidence === "holds") return "held";
    if (evidence === "void") return "void";
    if (press.due) return "waited";
    return press.state === "lost" ? rules.sinceLost(press, presses) : undefined;
  };
  const laterThere = (press: P) =>
    presses
      .slice(presses.indexOf(press) + 1)
      .some((other) => rules.targetOf(other) === rules.targetOf(press));
  // One that ends lets the next on its target be read against the same word of the home's.
  for (let went = true; went; ) {
    went = false;
    const targets = new Set<string>();
    for (const press of presses) {
      if (press.counted) {
        const end = rules.lines?.ownLine(press, presses);
        if (!end) continue;
        if (end === "held") forget(press);
        else drop(press, end);
        went = true;
        break;
      }
      const target = rules.targetOf(press);
      if (targets.has(target)) continue;
      targets.add(target);
      const end = endOf(press);
      if (!end) continue;
      // From here it waits as an accepted one does: a later reading may show the press after it instead.
      if (typeof end === "object")
        change(press.id, (entry) => ({ ...entry, state: "accepted", answeredAt: end.shownBy }));
      else if (
        end === "held" &&
        press.state !== "accepted" &&
        rules.lines?.isLine(press) &&
        laterThere(press)
      ) {
        const at = presses.indexOf(press);
        const rest = without(presses, press, end);
        presses = [...rest.slice(0, at), { ...press, counted: true }, ...rest.slice(at)];
        ended.push({ press, end });
      } else drop(press, end);
      went = true;
      break;
    }
  }
  return { presses, ended };
}
