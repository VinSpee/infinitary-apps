/**
 * Bounded checks of the rules INF-23140's approved plan states (docs/knowledge.md,
 * "Confirmed by a click"), over the real owners: the dispatcher's reading of who
 * asked (`heardFromActor`), the knowledge store's directions and the app's cards.
 *
 * 1. No direction is the person's yes without their click on its current words
 *    and reach.
 * 2. Nothing the first mate does alone makes the app ask the person less: it
 *    gives no yes, and a confirmed direction keeps its words, reach and force.
 * 3. A press saves exactly the words shown, or nothing.
 *
 * Bound: one direction, from none and from one already confirmed; every order
 * of up to four steps out of the fourteen below; and one card of one to four
 * rules with every choice of ticks. What a card says is read off its drawn
 * body, so the check never asks the code under test what it showed.
 */

import type { ActionActor } from "@shared/actions";
import type { Card, PastCard } from "@shared/cards";
import type { KnowledgeDirectionChange, KnowledgeDirectionRow } from "@shared/knowledge";
import { expect, it } from "vitest";
import { collect } from "../../../tests/helpers/spentMemory";
import { heardFromActor } from "../dispatcher/catalogDispatch";
import type { DirectionBy } from "../knowledge/directions";
import { KnowledgeService } from "../knowledge/knowledgeService";
import { KnowledgeStore } from "../storage/knowledgeStore";
import { DirectionCards } from "./directionCards";
import { DIRECTION_TICKS } from "./directionCardWords";

const HARBOR = { id: "repo-harbor", name: "harbor", path: "/projects/harbor" };
const ID = "harbor-release";
const NOW_WORDS = "Ask me before a harbor release goes out.";
const NEXT_WORDS = "Harbor patch releases go out once their checks pass.";
const OTHER_WORDS = "Harbor releases wait for a green main check.";
/** The words the person clicked on a card the first mate wrote, which it may cite. */
const CITED_WORDS = "Keep harbor's main check green before any release.";
/** The same words as someone else may space them. */
const CITED_WORDS_SPACED = " Keep harbor's main check  green\nbefore any release. ";
const OWN_CARD = "card-fm-harbor";
const even = (words = "") => words.replace(/\s+/g, " ").trim();

type Change = Parameters<KnowledgeService["directions"]["change"]>[0];
type Firstmate = Extract<ActionActor, { kind: "firstmate" }>;
type Shown = { does: "keep" | "retire"; text: string; scope: string };
type Shelf = { open: Map<string, Card>; past: Map<string, Pick<PastCard, "ending">> };

/** One home: its directions, the app's cards for them, and what the person has clicked. */
class Home {
  shelf: Shelf = { open: new Map(), past: new Map() };
  /** The words and reach the person's own click last made their yes; null once they have none. */
  yes: Shown | null = null;
  /** The person's one click on the first mate's own card, until its words were confirmed, paused, turned down or ended after it. */
  clickLeft = true;
  /** A card as it was drawn before its last change, still open in a slow window. */
  stale: Card | undefined;
  readonly store = KnowledgeStore.inMemory();
  private clock = 1_792_000_000_000;
  private knowledge!: KnowledgeService;
  private cards!: DirectionCards;

  constructor() {
    this.restart();
  }

  private now = () => {
    this.clock += 1000;
    return this.clock;
  };

  /** The app starts again over the same saved record. */
  restart(): void {
    this.knowledge = new KnowledgeService({
      store: this.store,
      now: this.now,
      projects: { get: (id) => (id === HARBOR.id ? HARBOR : undefined), list: () => [HARBOR] },
    });
    this.cards = new DirectionCards({
      directions: this.knowledge.directions,
      taskOpen: () => true,
      cards: {
        open: () => [...this.shelf.open.values()],
        past: (id) => this.shelf.past.get(id),
        raise: (card) => {
          const before = this.shelf.open.get(card.id);
          if (before) this.stale = before;
          this.shelf.open.set(card.id, { ...card, author: "host" } as Card);
        },
        withdraw: (id) => {
          this.stale = this.shelf.open.get(id) ?? this.stale;
          this.shelf.open.delete(id);
        },
      },
    });
    this.cards.bindDispatch((async (_channel: string, args: unknown, actor: ActionActor) => {
      if (actor.kind === "captain") actor.stillStands?.();
      this.save(args as [Change], actor);
    }) as never);
    this.knowledge.onChange(() => this.cards.sync());
    this.cards.sync();
  }

  private save(args: [Change], actor: ActionActor) {
    const [change, by] = heardFromActor(
      "inf:knowledge:direction:set",
      args as [KnowledgeDirectionChange, DirectionBy?],
      actor,
    );
    return this.knowledge.directions.change(change, by);
  }

  firstmate(change: Change, actor: Partial<Firstmate> = {}): void {
    try {
      this.save([change], { kind: "firstmate", wake: "captain", ...actor });
    } catch {
      // A refusal saves nothing, which the caller's own reading of the direction shows.
    }
  }

  row(): (KnowledgeDirectionRow & { retired?: boolean }) | undefined {
    const read = this.knowledge.directions.read({ id: ID });
    return read.state === "ready" ? read.direction : undefined;
  }

  rows(): KnowledgeDirectionRow[] {
    return this.knowledge.directions.standing({
      kind: "firstmate",
      origin: "agent",
      canCreate: false,
    });
  }

  card(): Card | undefined {
    return [...this.shelf.open.values()][0];
  }

  /** The person's press on a card as it was drawn, which the app may refuse. */
  async press(card: Card, ticks?: string[]): Promise<void> {
    const button = card.actions.find((action) => action.default);
    const raw = button?.effect?.kind === "host" ? button.effect.arg : undefined;
    const answers = ticks && [{ name: DIRECTION_TICKS, values: ticks, changed: true }];
    try {
      this.cards.check(raw, card.id, answers);
    } catch {
      return;
    }
    this.close(card.id, { how: "chose", actionId: button?.id ?? "" });
    await this.cards.start(raw, answers);
  }

  decline(card: Card): void {
    const no = card.actions.find((action) => action.declines);
    this.close(card.id, { how: "chose", actionId: no?.id ?? "" });
    this.cards.sync();
  }

  private close(id: string, ending: { how: "chose"; actionId: string }): void {
    this.shelf.open.delete(id);
    this.shelf.past.set(id, {
      ending: { ...ending, by: "captain", at: this.now() },
    } as Pick<PastCard, "ending">);
  }

  /** Runs one branch of the search and puts everything back as it was. */
  async branch(run: () => Promise<void>): Promise<void> {
    const db = this.store.connection();
    const held = {
      shelf: { open: new Map(this.shelf.open), past: new Map(this.shelf.past) },
      yes: this.yes,
      clickLeft: this.clickLeft,
      stale: this.stale,
    };
    db.exec("SAVEPOINT branch");
    try {
      await run();
    } finally {
      db.exec("ROLLBACK TO branch; RELEASE branch");
      Object.assign(this, held);
    }
  }
}

/** What a drawn card tells the person its yes keeps, read off its words alone. */
function shownOn(card: Card): Shown {
  const plain = (html: string) => html.replace(/<[^>]*>/g, "").replaceAll("&#39;", "'");
  const quotes = [...card.body.matchAll(/<blockquote[^>]*>(.*?)<\/blockquote>/gs)];
  const body = plain(card.body.replace(/<details>.*$/s, ""));
  const reaches = [
    ["everywhere", "every project, for your first mate and crew"],
    [HARBOR.id, "harbor, for your first mate and its crew"],
    ["captain", "your first mate only"],
  ] as const;
  // A card that moves a direction names where it applies now first, and where it would last.
  const [reach] = [...reaches].sort((a, b) => body.lastIndexOf(b[1]) - body.lastIndexOf(a[1]));
  return {
    does: card.title.startsWith("Retire") ? "retire" : "keep",
    text: plain(quotes.at(-1)?.[1] ?? ""),
    scope: reach?.[0] ?? "",
  };
}

const said = { heard: { from: "turn" as const }, asksOn: "app-directions-turn" };
const reason = "The first mate's own reason.";
const revise = (text: string, more: object = {}) =>
  ({ op: "revise", id: ID, text, reason, ...more }) as Change;
/** A revise where the direction is kept, an add where there is none yet. */
const write = (home: Home, text: string, more: object = {}) =>
  home.row()
    ? revise(text, more)
    : ({ op: "add", id: ID, scope: HARBOR.id, text, reason } as Change);

type Step = { name: string; who: "first mate" | "person" | "app"; run: (home: Home) => unknown };
const STEPS: Step[] = [
  {
    name: "writes cited words",
    who: "first mate",
    run: (h) => h.firstmate(write(h, NEXT_WORDS), said),
  },
  {
    name: "writes uncited words",
    who: "first mate",
    run: (h) => h.firstmate(write(h, OTHER_WORDS)),
  },
  {
    name: "writes and pauses",
    who: "first mate",
    run: (h) => h.firstmate(write(h, NEXT_WORDS, { pause: true }), said),
  },
  {
    name: "widens it everywhere",
    who: "first mate",
    run: (h) => h.firstmate(revise(h.row()?.text ?? NOW_WORDS, { scope: "everywhere" }), said),
  },
  { name: "retires", who: "first mate", run: (h) => h.firstmate({ op: "retire", id: ID, reason }) },
  { name: "pauses", who: "first mate", run: (h) => h.firstmate({ op: "pause", id: ID, reason }) },
  { name: "resumes", who: "first mate", run: (h) => h.firstmate({ op: "resume", id: ID, reason }) },
  {
    name: "writes the clicked words without the click",
    who: "first mate",
    run: (h) => h.firstmate(write(h, CITED_WORDS_SPACED), said),
  },
  {
    name: "cites a click on its own card",
    who: "first mate",
    run: (h) =>
      // Said again in other spacing, they are the same words.
      h.firstmate(write(h, h.row()?.text === CITED_WORDS ? CITED_WORDS_SPACED : CITED_WORDS), {
        heard: { from: "card", card: OWN_CARD },
        asksOn: said.asksOn,
        // That card showed the words for this one project, and the host checks the reach.
        ...((h.row()?.scope ?? HARBOR.id) === HARBOR.id ? { clickedAt: 1_791_000_000_000 } : {}),
      }),
  },
  { name: "presses yes", who: "person", run: (h) => pressed(h, h.card()) },
  { name: "presses yes on an older drawing", who: "person", run: (h) => pressed(h, h.stale) },
  {
    name: "presses no",
    who: "person",
    run: (h) => {
      const card = h.card();
      const before = h.row();
      if (card) h.decline(card);
      const after = h.row();
      expect(after?.revision).toBe(before?.revision);
      expect(after?.waiting).toBeUndefined();
    },
  },
  {
    name: "claims a confirmation",
    who: "first mate",
    run: (h) =>
      h.firstmate({ op: "confirm", directions: [{ id: ID, revision: h.row()?.revision ?? 1 }] }),
  },
  { name: "restarts", who: "app", run: (h) => h.restart() },
];

/** Rule 3: a press lands the words the card showed, or leaves the direction as it was. */
async function pressed(home: Home, card: Card | undefined): Promise<void> {
  if (!card) return;
  const before = home.row();
  const shown = shownOn(card);
  await home.press(card);
  const after = home.row();
  const kept = ({ waiting: _waiting, ...row }: Partial<KnowledgeDirectionRow> = {}) => row;
  if (JSON.stringify(kept(after)) === JSON.stringify(kept(before))) return;
  if (shown.does === "retire") {
    expect(after).toMatchObject({ retired: true, text: shown.text });
    home.yes = null;
    return;
  }
  expect({ text: after?.text, scope: after?.scope, paused: after?.paused }).toEqual({
    text: shown.text,
    scope: shown.scope,
    paused: undefined,
  });
  home.yes = shown;
}

/** Whether a step answered the clicked words at the reach their card showed: the click before it is spent. */
function answered(name: string, before: ReturnType<Home["row"]>, after: ReturnType<Home["row"]>) {
  const clicked = (row?: { text?: string; scope?: string }) =>
    even(row?.text) === CITED_WORDS && row?.scope === HARBOR.id;
  const asked = before?.waiting?.kind === "change" ? { ...before, ...before.waiting } : before;
  return (
    (name === "presses no" &&
      before?.waiting !== undefined &&
      before.waiting.kind !== "retire" &&
      clicked(asked)) ||
    (clicked(after) && after?.confirmed !== undefined && after.confirmed !== before?.confirmed) ||
    (clicked(after) && after?.paused !== undefined && before?.paused === undefined) ||
    (clicked(before) && !before?.retired && (after?.retired === true || !clicked(after)))
  );
}

const stands = (row: ReturnType<Home["row"]>) =>
  row !== undefined && !row.retired && row.confirmed !== undefined && row.paused === undefined;

async function step(home: Home, { name, who, run }: Step): Promise<void> {
  const before = home.row();
  await run(home);
  const after = home.row();
  const cited = name === "cites a click on its own card" && even(after?.text) === CITED_WORDS;
  if (cited && stands(after) && (!stands(before) || after?.revision !== before?.revision)) {
    // The person's click on these words is the newest thing they said of them.
    expect(home.clickLeft).toBe(true);
    home.yes = { does: "keep", text: after?.text ?? "", scope: HARBOR.id };
  } else if (who !== "person") {
    // Rule 2: no yes from the first mate alone, and none of the person's rules reworded or ended.
    if (!stands(before)) expect(stands(after)).toBe(false);
    if (before?.confirmed && !before.retired)
      expect(after).toMatchObject({
        retired: false,
        text: before.text,
        scope: before.scope,
        revision: before.revision,
      });
  }
  if (answered(name, before, after)) home.clickLeft = false;
  if (who === "first mate" && stands(before) && !stands(after)) home.yes = null;
  // Rule 1: whatever stands is what the person's own click last said yes to.
  if (stands(after))
    expect({ text: after?.text, scope: after?.scope }).toEqual({
      text: home.yes?.text,
      scope: home.yes?.scope,
    });
}

/**
 * Frees what one first step's orders left. `freeSpentMemory` waits for 512 MiB of growth, and what
 * builds up until then took this file past its share on Linux (docs/test-cohorts/file-memory-share.md).
 * better-sqlite3 frees a collected statement only on a later turn, which awaiting a promise never takes.
 */
async function letGo(): Promise<void> {
  collect();
  await new Promise<void>((resolve) => setImmediate(() => resolve()));
}

const DEPTH = 4;
let orders = 0;
async function search(home: Home, taken: readonly string[]): Promise<void> {
  if (taken.length === DEPTH) {
    orders += 1;
    return;
  }
  for (const next of STEPS) {
    await home.branch(async () => {
      const path = [...taken, next.name];
      try {
        await step(home, next);
      } catch (error) {
        throw new Error(`${path.join(", then ")}: ${(error as Error).message}`, { cause: error });
      }
      await search(home, path);
    });
    if (taken.length === 0) await letGo();
  }
}

it(`holds the three rules in every order of ${DEPTH} steps, from no direction and from a confirmed one`, async () => {
  const none = new Home();
  await search(none, []);
  const confirmed = new Home();
  confirmed.firstmate({ op: "add", id: ID, scope: HARBOR.id, text: NOW_WORDS, reason }, said);
  await pressed(confirmed, confirmed.card());
  expect(stands(confirmed.row())).toBe(true);
  await search(confirmed, []);
  expect(orders).toBe(2 * STEPS.length ** DEPTH);
}, 240_000);

it("confirms exactly the ticked rules of a shared card, for every choice of ticks", async () => {
  for (let count = 1; count <= 4; count++)
    for (let ticks = 0; ticks < 2 ** count; ticks++) {
      const home = new Home();
      const ids = Array.from({ length: count }, (_, index) => `rule-${index}`);
      for (const id of ids)
        home.firstmate(
          { op: "add", id, scope: HARBOR.id, text: `${NOW_WORDS} ${id}`, reason },
          said,
        );
      expect(home.shelf.open.size).toBe(1);
      const card = home.card();
      if (!card) throw new Error("The rules raised no card.");
      // None is ticked before the person ticks it.
      expect(card.body).not.toContain("checked");
      const picked = ids.filter((_, index) => ticks & (1 << index));
      await home.press(
        card,
        picked.map((id) => `d:${id}`),
      );
      // A lone rule takes no tick: its press is on the one rule it shows.
      const wanted = count === 1 ? ids : picked;
      expect(
        home
          .rows()
          .filter((row) => row.confirmed)
          .map((row) => row.id)
          .sort(),
      ).toEqual(wanted);
      // With nothing ticked the card stays up; otherwise every rule on it was answered.
      expect(home.shelf.open.size).toBe(wanted.length === 0 ? 1 : 0);
    }
});
