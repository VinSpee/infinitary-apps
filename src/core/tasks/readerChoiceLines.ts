import type { Card } from "@shared/cards";
import type { HoldOverride } from "@shared/holds";
import { englishOf, said } from "@shared/i18n/said";
import { CREWMATE_TAB_VIA } from "@shared/provenance";
import type { TimelineEntry } from "@shared/timeline";
import {
  readerSavedAnswer,
  readerSavedLine,
  readerWroteCard,
  withReaderDataReminder,
} from "../orchestrator/readerData";
import {
  CHOICE_LINE,
  CLOSING_CARD_KEY,
  CONSENT_LINE,
  ORIGIN_CARD_KEY,
  UNNAMED_CLICK,
  UNNAMED_OVERRIDE_OPENING,
  UNSAID_CHOICE_OPENING,
  WORDS_CARD_KEY,
  YES_LINE,
} from "../storage/choiceLine";
import type { TaskEvent } from "../storage/taskEventStore";
import { savedSaid } from "./taskFeed";
import { ORIGIN_NOTE_KEY, savedOriginOf } from "./taskOrigin";
import type { TaskTimeline, TimelineRecord } from "./taskTimeline";

type ChoiceTask = { shape?: { unsafe_data_reader?: boolean } | null };

type FamilyTasks = {
  get(id: string): ChoiceTask | undefined;
  graph: { ancestors(id: string): ChoiceTask[] };
};

type ChoiceTasks = FamilyTasks & {
  eventsOfKinds(id: string, kinds: readonly TaskEvent["kind"][]): TaskEvent[];
};

type Cards = Pick<TaskTimeline, "card">;

/** What a choice's line quotes: the card's title and the button's label, and whose they are when it says. */
type Quoted = { cardId?: string; words?: { choice: string; card: string } };

const wordsOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** The choice a "Filed from your choice" line quotes, on the task filed from it or a copy Start again made. */
function quotedChoice(event: TaskEvent): Quoted | undefined {
  if (event.kind !== "note") return undefined;
  const cardOf = (id: unknown) => (typeof id === "string" && id ? { cardId: id } : {});
  const origin = savedOriginOf(event);
  if (origin?.kind === "chose")
    return {
      ...cardOf(origin.cardId),
      words: { choice: origin.choice, card: wordsOf(origin.card) },
    };
  const fact = savedSaid(event.data?.said);
  if (fact?.m === CHOICE_LINE)
    return {
      ...cardOf(event.data?.[ORIGIN_CARD_KEY]),
      words: { choice: wordsOf(fact.a?.choice), card: wordsOf(fact.a?.card) },
    };
  return !fact && !origin && event.text.startsWith(UNSAID_CHOICE_OPENING) ? {} : undefined;
}

/** Whether the record holds the card and no reader's words reach it. */
const plainCard = (card: Card | undefined, tasks: FamilyTasks): boolean =>
  card !== undefined && !readerWroteCard(tasks, card);

/**
 * Whose words a card's are where a line quotes them: marked under the card's
 * key, as a read of the card marks them, when a reader's words reach it
 * (`readerWroteCard`), and when the line names no card the record still
 * holds, since nothing then says they are not a reader's. Undefined for any
 * other card, whose words read as written.
 */
function readerFence(
  cardId: string | undefined,
  taskId: string,
  tasks: ChoiceTasks,
  cards: Cards,
): string | undefined {
  if (cardId !== undefined && plainCard(cards.card(cardId), tasks)) return undefined;
  return cardId === undefined ? `task:${taskId}` : `card:${cardId}`;
}

/**
 * The line and saved origin of work filed from the captain's choice, as an
 * agent reads them: on a reader's card, the button's label and the card's
 * title between marks, what the captain wrote with the click as written. A
 * line that no longer reads as written from those words is marked whole.
 */
function servedChoice(
  event: TaskEvent,
  tasks: ChoiceTasks,
  cards: Cards,
): { event: TaskEvent; fence: string } | undefined {
  const quoted = quotedChoice(event);
  const fence = quoted && readerFence(quoted.cardId, event.taskId, tasks, cards);
  if (!quoted || !fence) return undefined;
  const line = (words: (saved: string) => string) =>
    quoted.words &&
    englishOf(
      said(CHOICE_LINE, { choice: words(quoted.words.choice), card: words(quoted.words.card) }),
    );
  const mark = (words: string) => (words ? readerSavedLine(fence, words) : words);
  const text = (line((words) => words) === event.text && line(mark)) || mark(event.text);
  // The line's saved message names the words unmarked; an agent reads the marked line alone.
  const { said: _said, ...data } = event.data ?? {};
  const origin = savedOriginOf(event);
  const saved = (words: string) => (words ? readerSavedAnswer(fence, words) : words);
  return {
    fence,
    event: {
      ...event,
      text: withReaderDataReminder(text),
      data: {
        ...data,
        ...(origin?.kind === "chose"
          ? {
              [ORIGIN_NOTE_KEY]: {
                ...origin,
                choice: saved(origin.choice),
                card: saved(wordsOf(origin.card)),
              },
            }
          : {}),
      },
    },
  };
}

/**
 * Whether words saved with no card may be a button's label on a reader's
 * card: they read as a click's (`choiceWords`), and the task or one it is part
 * of, whose cards alone they could be cited from, is a reader's.
 */
function unnamedClick(words: string, taskId: string, tasks: FamilyTasks): boolean {
  return (
    words.includes(UNNAMED_CLICK) &&
    [tasks.get(taskId), ...tasks.graph.ancestors(taskId)].some(
      (task) => task?.shape?.unsafe_data_reader === true,
    )
  );
}

/** The card whose own words a task's override keeps (`HoldOverride.card`), for a line that quotes them again. */
export function overrideCard(
  override: HoldOverride,
  taskId: string,
  tasks: FamilyTasks,
): string | undefined {
  if (override.direction) return undefined;
  return override.card ?? (unnamedClick(override.words, taskId, tasks) ? "" : undefined);
}

/**
 * The one card a line that quotes several yeses keeps for them, since it is
 * marked whole: the first a reader's words reach, or that nothing names, and
 * any other where there is none.
 */
export function quotedCard(
  ids: readonly (string | undefined)[],
  tasks: FamilyTasks,
  cards: { get(id: string): Card | undefined },
): string | undefined {
  const named = ids.filter((id) => id !== undefined);
  return named.find((id) => !plainCard(cards.get(id), tasks)) ?? named[0];
}

/**
 * The fence for words a line quotes as the captain's, by the card it keeps
 * for them (`WORDS_CARD_KEY`): none where they typed them.
 */
function wordsFence(
  words: string,
  card: unknown,
  taskId: string,
  tasks: ChoiceTasks,
  cards: Cards,
): string | undefined {
  if (typeof card === "string") return readerFence(card || undefined, taskId, tasks, cards);
  return card !== null && unnamedClick(words, taskId, tasks) ? `task:${taskId}` : undefined;
}

/** What a line's message, or a fact beside it, takes from the card the captain pressed: its button's label, and what their yes covers. */
const FROM_CARD = ["words", "label", "consent", "covers"] as const;

/** Of those, the label itself, by the name its holder gives it. */
const quoteIn = (holder: Record<string, unknown> | undefined): string =>
  wordsOf(holder?.words) || wordsOf(holder?.label) || wordsOf(holder?.consent);

/** Those parts of a line's message or of a fact beside it, each as `mark` gives it. */
function cardParts(
  holder: Record<string, unknown> | undefined,
  mark: (words: string) => string,
): Record<string, string> {
  return Object.fromEntries(
    FROM_CARD.flatMap((key) => {
      const words = wordsOf(holder?.[key]);
      return words ? [[key, mark(words)]] : [];
    }),
  );
}

/**
 * Whether a line that names no card quotes a click where it was saved before
 * lines did: an override's, a check's, and a kept yes on a reader's own task,
 * whose card is always that task's.
 */
function olderQuote(event: TaskEvent, message: string | undefined, tasks: ChoiceTasks): boolean {
  if (event.actor === "firstmate" && event.text.startsWith(UNNAMED_OVERRIDE_OPENING)) return true;
  if (message === CONSENT_LINE) return true;
  return message === YES_LINE && tasks.get(event.taskId)?.shape?.unsafe_data_reader === true;
}

/**
 * A line that quotes the captain's words, as an agent reads it: on a reader's
 * card, the button's label between marks where they pressed one, and what
 * they typed as written, in the line and in the facts kept beside it. A line
 * that no longer reads as written from its message is marked whole.
 */
function servedQuote(
  event: TaskEvent,
  tasks: ChoiceTasks,
  cards: Cards,
): { event: TaskEvent; fence?: string } | undefined {
  const data = event.data ?? {};
  // The facts kept beside a line that hold the captain's words and their card
  // (`HoldOverride`, `CaptainAllowance`, `BacklogStart`, their answer on a check's card).
  const { override, overrideWithdrawn, allowanceWithdrawn, basis, validationDecision } = data;
  const takenBack = allowanceWithdrawn as { card?: unknown } | undefined;
  const card = WORDS_CARD_KEY in data ? data[WORDS_CARD_KEY] : takenBack?.card;
  const fenceOf = (words: string, on: unknown) =>
    words ? wordsFence(words, on, event.taskId, tasks, cards) : undefined;
  const marked: Record<string, unknown> = {};
  const closing = wordsOf(data.captainWords);
  const closingFence = fenceOf(closing, data[CLOSING_CARD_KEY]);
  if (closingFence) marked.captainWords = readerSavedAnswer(closingFence, closing);
  /** A kept fact with its card's words marked, by the card it names or the line's own; a direction's words are no card's. */
  const beside = (kept: Record<string, unknown> | undefined) => {
    const fence = kept?.direction ? undefined : fenceOf(quoteIn(kept), kept?.card ?? card);
    return fence && { ...kept, ...cardParts(kept, (words) => readerSavedAnswer(fence, words)) };
  };
  const facts = { override, overrideWithdrawn, allowanceWithdrawn, basis, validationDecision };
  for (const [key, kept] of Object.entries(facts)) {
    const served = beside(kept as Record<string, unknown> | undefined);
    if (served) marked[key] = served;
  }
  // A write of the task's yeses keeps the whole list beside its line.
  if (Array.isArray(data.captainAllowances))
    marked.captainAllowances = data.captainAllowances.map((yes) => beside(yes) ?? yes);

  const message = savedSaid(data.said);
  const quote = quoteIn(message?.a);
  // A line keeps the card of the words it quotes, but for one from before lines did.
  const quotes = typeof card === "string" || olderQuote(event, message?.m, tasks);
  const fence = quotes ? fenceOf(quote || event.text, card) : undefined;
  if (!fence)
    return Object.keys(marked).length > 0
      ? { event: { ...event, data: { ...data, ...marked } } }
      : undefined;
  const line = (mark: (words: string) => string) =>
    message && quote
      ? englishOf({ ...message, a: { ...message.a, ...cardParts(message.a, mark) } })
      : undefined;
  const text =
    (line((words) => words) === event.text && line((words) => readerSavedLine(fence, words))) ||
    readerSavedLine(fence, event.text);
  const { said: _said, ...saved } = data;
  return {
    fence,
    event: { ...event, text: withReaderDataReminder(text), data: { ...saved, ...marked } },
  };
}

type Relayed = { from?: string; text: string; at: number; line?: number };

/** The captain's words a report's event keeps as passed on (`RelayedCaptainWords`). */
function relayedIn(event: TaskEvent): Relayed | undefined {
  const words = event.data?.captainWords as Partial<Relayed> | undefined;
  return words && typeof words.text === "string" && typeof words.at === "number"
    ? (words as Relayed)
    : undefined;
}

/**
 * The captain's words a reader's report passed on, as an agent reads them on
 * the report and in the origin of work filed from it: a click's words are the
 * button's label and the card's title with what the captain wrote after them
 * (`choiceWords`), marked whole when a reader's words reach that card. A
 * reply's words, which name their thread line, and a Crewmate tab line are
 * the captain's alone. The origin names no card, so it is read from the
 * report that passed the same words on.
 */
function servedRelayed(event: TaskEvent, tasks: ChoiceTasks, cards: Cards): TaskEvent {
  const origin = event.kind === "note" ? savedOriginOf(event) : undefined;
  const passed = origin?.kind === "report" ? origin : undefined;
  const words = event.kind === "report" ? relayedIn(event) : passed?.words;
  const reporter = passed?.taskId ?? event.taskId;
  if (!words || words.line !== undefined) return event;
  if (tasks.get(reporter)?.shape?.unsafe_data_reader !== true) return event;
  const from = passed
    ? tasks
        .eventsOfKinds(reporter, ["report"])
        .map(relayedIn)
        .find((said) => said?.at === words.at && said.text === words.text)?.from
    : (words as Relayed).from;
  if (from === CREWMATE_TAB_VIA) return event;
  const fence = readerFence(from, reporter, tasks, cards);
  if (!fence) return event;
  const marked = { ...words, text: readerSavedAnswer(fence, words.text) };
  return {
    ...event,
    data: {
      ...event.data,
      ...(passed ? { [ORIGIN_NOTE_KEY]: { ...passed, words: marked } } : { captainWords: marked }),
    },
  };
}

/**
 * A task's timeline as an agent reads it (the `tasks` read's `timeline`
 * field), every line that quotes the captain's choice on a reader's card
 * served with the card's words marked: the line of work filed from it
 * (`servedChoice`), a line that quotes the button's label as their words
 * (`servedQuote`) and the words a report passed on from it
 * (`servedRelayed`). The summary is the line itself, cut to one line and
 * then marked whole when the cut changed it.
 */
export function servedChoiceLines<
  T extends { entry: TimelineEntry; record: TimelineRecord | null },
>(sources: readonly T[], tasks: ChoiceTasks, cards: Cards): T[] {
  return sources.map((source) => {
    const { entry, record } = source;
    if (record?.source !== "task-event") return source;
    const choice =
      servedChoice(record.event, tasks, cards) ?? servedQuote(record.event, tasks, cards);
    if (!choice?.fence) {
      const event = choice?.event ?? servedRelayed(record.event, tasks, cards);
      return event === record.event ? source : { ...source, record: { ...record, event } };
    }
    const summary =
      entry.summary === record.event.text
        ? choice.event.text
        : withReaderDataReminder(readerSavedLine(choice.fence, entry.summary));
    return { ...source, entry: { ...entry, summary }, record: { ...record, event: choice.event } };
  });
}
