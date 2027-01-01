import { randomUUID } from "node:crypto";
import type { CardAnswer } from "@shared/cardAnswers";
import { type Card, FIRSTMATE_CARD_META, type PastCard } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { englishOf, said } from "@shared/i18n/said";
import type { KnowledgeDirectionChange } from "@shared/knowledge";
import {
  CHANGE_SETTING_OP,
  type DirectionPressArg,
  directionPressArgSchema,
} from "@shared/settingPress";
import { askingViewActor } from "../askedFromAView";
import type { CoreDispatch } from "../dispatcher";
import type { StandingDirections } from "../knowledge/directions";
import {
  DIRECTION_TICKS,
  type DirectionOffer,
  directionOffer,
  englishTitle,
  type WaitingDirection,
} from "./directionCardWords";
import type { WakeFacts } from "./wakes";

type SettingChanged = Extract<WakeFacts, { kind: "setting-change" }>;
type CardInput = Omit<Card, "author" | "priority" | "status" | "createdAt" | "replies">;
type Rows = [WaitingDirection, ...WaitingDirection[]];

/** Every card of this owner's, whichever ask it carries. */
const CARD_PREFIX = "app-direction";
const KEEP_ACTION = "not-now";

/** The one card every rule a turn cites shares. */
export function turnDirectionsCardId(): string {
  return `${CARD_PREFIX}s-${randomUUID().slice(0, 8)}`;
}

/** The press found other directions than its card shows, so nothing was saved. */
class DirectionMoved extends Error {}

function parsedArg(raw: string | undefined): DirectionPressArg | undefined {
  try {
    return directionPressArgSchema.parse(JSON.parse(raw ?? ""));
  } catch {
    return undefined;
  }
}

/**
 * The cards that ask the person to confirm, change, retire or resume a
 * standing direction (docs/knowledge.md, "Confirmed by a click"). Each is
 * drawn from the asks the store holds, so a direction that moves draws its
 * card again and one with nothing left to ask takes it down. The press saves
 * the words the card showed, as the person, or nothing: the facts are read
 * again before the card closes and once more in the change's own step.
 */
export class DirectionCards {
  private dispatch: CoreDispatch | undefined;
  private tell: (facts: SettingChanged) => void = () => {};
  /** Cards whose press passed its check and whose change has not settled: a redraw waits for it. */
  private readonly pressing = new Set<string>();
  private syncing = false;

  constructor(
    private readonly options: {
      directions: Pick<StandingDirections, "waiting" | "decline">;
      /** Whether a task is still open, so a direction can wait for its end. */
      taskOpen: (taskId: string) => boolean;
      cards: {
        open: () => readonly Pick<Card, "id" | "title" | "body" | "actions" | "author">[];
        past: (id: string) => Pick<PastCard, "ending"> | undefined;
        raise: (card: CardInput) => void;
        withdraw: (id: string, reason: string) => void;
      };
    },
  ) {}

  bindDispatch(dispatch: CoreDispatch): void {
    this.dispatch = dispatch;
  }

  /** How each press went, which the first mate hears once. */
  attachFirstmate(tell: (facts: SettingChanged) => void): void {
    this.tell = tell;
  }

  owns(cardId: string): boolean {
    return cardId.startsWith(CARD_PREFIX);
  }

  /** Every card brought to what its directions ask now: at start, on each change and on each answer. */
  sync(): void {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const open = new Map(
        this.options.cards
          .open()
          .filter((card) => card.author === "host" && this.owns(card.id))
          .map((card) => [card.id, card]),
      );
      for (const id of new Set(this.options.directions.waiting().map((row) => row.waiting.card))) {
        // A card still up was refused after its own check passed, so no press holds it.
        if (open.has(id)) this.pressing.delete(id);
        if (this.pressing.has(id)) continue;
        this.settleDeclined(id, open.has(id));
        const rows = this.rowsOf(id);
        if (!rows) continue;
        const next = this.cardOf(id, directionOffer(id, rows));
        const shown = open.get(id);
        open.delete(id);
        if (
          shown?.title !== next.title ||
          shown.body !== next.body ||
          shown.actions[0]?.id !== next.actions[0]?.id
        )
          this.options.cards.raise(next);
      }
      for (const id of open.keys())
        if (!this.pressing.has(id) && !this.rowsOf(id))
          this.options.cards.withdraw(id, "direction-changed");
    } finally {
      this.syncing = false;
    }
  }

  /** The person's no, read off the closed card itself, so a quit between the two loses none. */
  private settleDeclined(card: string, open: boolean): void {
    if (open) return;
    const ending = this.options.cards.past(card)?.ending;
    if (!ending || (ending.by !== undefined && ending.by !== "captain")) return;
    const declined =
      ending.how === "dismissed" || (ending.how === "chose" && ending.actionId === KEEP_ACTION);
    if (!declined) return;
    const asked = this.options.directions
      .waiting()
      .filter((row) => row.waiting.card === card && row.waiting.at <= ending.at);
    if (asked.length > 0)
      this.options.directions.decline(
        card,
        asked.map((row) => row.id),
      );
  }

  /** The directions one card asks about now; a card holds one kind of ask. */
  private rowsOf(card: string): Rows | undefined {
    const rows = this.options.directions
      .waiting()
      .filter((row) => row.waiting.card === card)
      .sort((a, b) => a.waiting.at - b.waiting.at || a.id.localeCompare(b.id));
    const kind = rows[0]?.waiting.kind;
    const same = rows.filter((row) => row.waiting.kind === kind);
    return same.length > 0 ? (same as Rows) : undefined;
  }

  private cardOf(id: string, offer: DirectionOffer): CardInput {
    const arg: DirectionPressArg = { card: id, action: "direction", stands: offer.stands };
    return {
      id,
      meta: FIRSTMATE_CARD_META,
      title: englishTitle(offer),
      body: offer.body,
      actions: [
        {
          // A window still showing older words presses an action this card no longer has.
          id: `press-${offer.stands}`,
          label: englishOf(offer.accept),
          default: true,
          ...(offer.danger ? { danger: true } : {}),
          effect: { kind: "host", op: CHANGE_SETTING_OP, arg: JSON.stringify(arg) },
        },
        { id: KEEP_ACTION, label: englishOf(offer.decline), declines: true },
      ],
    };
  }

  /** The press, before its card closes: throws, with the card drawn again, unless the card's words still stand. */
  check(raw: string | undefined, cardId: string, answers: readonly CardAnswer[] | undefined): void {
    const arg = parsedArg(raw);
    if (arg?.card !== cardId) throw new Error(m.devicesPressChanged());
    try {
      const { rows, offer } = this.stillStands(arg);
      if (offer.ticks && this.ticked(rows, answers).length === 0)
        throw new Error(m.knowledgeDirectionCardTickOne());
    } catch (error) {
      if (!(error instanceof DirectionMoved)) throw error;
      this.sync();
      throw new Error(m.devicesPressChanged());
    }
    this.pressing.add(cardId);
  }

  /** Saves what the press asked for; a change that did not go through brings its card back. */
  async start(raw: string | undefined, answers: readonly CardAnswer[] | undefined): Promise<void> {
    const arg = parsedArg(raw);
    if (!arg) return;
    let title = "";
    try {
      const { rows, offer } = this.stillStands(arg);
      title = englishTitle(offer);
      const yes = offer.ticks ? this.ticked(rows, answers) : rows;
      if (yes.length === 0) throw new DirectionMoved();
      await this.save(arg, title, yes as Rows);
      const left = rows.filter((row) => !yes.includes(row)).map((row) => row.id);
      const named = (each: readonly string[]) => each.map((id) => `d:${id}`).join(", ");
      this.tell({
        kind: "setting-change",
        what: "direction",
        outcome: "applied",
        title,
        // i18n-exempt: served to the first mate, never shown to a person
        reason: `Changed: ${named(yes.map((row) => row.id))}.${left.length > 0 ? ` Left as guidance, never to be asked again in these words: ${named(left)}.` : ""}`,
      });
    } catch (error) {
      const why = error instanceof DirectionMoved ? "devicesPressChanged" : "settingsSaveFailed";
      this.tell({
        kind: "setting-change",
        what: "direction",
        outcome: "failed",
        title: title || arg.card,
        reason: englishOf(said(why)),
      });
    } finally {
      this.pressing.delete(arg.card);
      this.sync();
    }
  }

  private ticked(rows: Rows, answers: readonly CardAnswer[] | undefined): WaitingDirection[] {
    const picked = answers?.find((answer) => answer.name === DIRECTION_TICKS && !answer.skipped);
    return rows.filter((row) => picked?.values.includes(`d:${row.id}`));
  }

  /** The card's directions as they stand now, when they are the ones it was drawn from. */
  private stillStands(arg: DirectionPressArg): { rows: Rows; offer: DirectionOffer } {
    const rows = this.rowsOf(arg.card);
    const offer = rows && directionOffer(arg.card, rows);
    if (!rows || offer?.stands !== arg.stands) throw new DirectionMoved();
    const [row] = rows;
    const until = row.waiting.until?.taskId;
    // A task that closed since can no longer end the direction, so the shown change cannot be kept.
    if (until !== undefined && until !== row.until?.taskId && !this.options.taskOpen(until)) {
      this.options.directions.decline(arg.card, [row.id]);
      throw new DirectionMoved();
    }
    return { rows, offer };
  }

  private async save(arg: DirectionPressArg, title: string, rows: Rows): Promise<void> {
    const dispatch = this.dispatch;
    if (!dispatch) throw new DirectionMoved();
    await dispatch("inf:knowledge:direction:set", [changeOf(rows)], {
      kind: "captain" as const,
      ...askingViewActor(),
      pressed: { card: arg.card, title: title.slice(0, 400) },
      stillStands: () => void this.stillStands(arg),
    });
  }
}

/** The change a card's yes makes: exactly the words, reach and end its rows showed. */
function changeOf(rows: Rows): KnowledgeDirectionChange {
  const [row] = rows;
  const { waiting } = row;
  const target = { id: row.id, expectedRevision: row.revision, reason: waiting.reason };
  switch (waiting.kind) {
    case "confirm":
      return { op: "confirm", directions: rows.map(({ id, revision }) => ({ id, revision })) };
    case "change":
      return {
        op: "revise",
        ...target,
        text: waiting.text ?? row.text,
        scope: waiting.scope ?? row.scope,
        // An end that stays is left out: naming its task again would ask for one still open.
        ...(waiting.until?.taskId === row.until?.taskId
          ? {}
          : { until: waiting.until ? { task: waiting.until.taskId } : null }),
      };
    case "retire":
      return { op: "retire", ...target };
    case "resume":
      return { op: "resume", ...target };
  }
}
