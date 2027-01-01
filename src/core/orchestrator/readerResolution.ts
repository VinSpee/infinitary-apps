import type { Card, CardAction } from "@shared/cards";
import { cardWords } from "@shared/cardWords";
import type { CardResolution } from "../storage/cardStore";
import type { CardThreads } from "./cardThreads";
import {
  answersWithAuthorWordsMarked,
  carriedWithAuthorWordsMarked,
  choiceWithAuthorWordsMarked,
} from "./readerData";

type ReaderCards = {
  readonly threads: Pick<
    CardThreads,
    "consents" | "readerCard" | "servedCardBody" | "servedCardWords"
  >;
  newestForTask(taskId: string): Card | undefined;
  newestResolutionForTask(taskId: string): CardResolution | undefined;
};

/** A task's newest card body as the by-key read serves it (`CardThreads.servedCardBody`). */
export function servedNewestBody(cards: ReaderCards, taskId: string): string | undefined {
  const card = cards.newestForTask(taskId);
  return card ? cards.threads.servedCardBody(card) : undefined;
}

/**
 * That body's words, marked as its body is: the words are taken from the
 * saved body before a reader's marks go around them, so markup in the body
 * can never become a mark.
 */
export function servedNewestWords(cards: ReaderCards, taskId: string): string | undefined {
  const card = cards.newestForTask(taskId);
  return card ? cards.threads.servedCardBody(card, cardWords) : undefined;
}

/**
 * A task's newest captain resolution as the by-key read serves it
 * (`newestResolutionForTask`): a reader's card and closing offer with
 * their title, body, choices, the option labels in the captain's answers
 * and the words the captain's notes picked marked as data, the captain's own
 * written words left as written, with the same marks as the newest body, so
 * a body the two share is still shown once.
 */
export function servedResolutionForTask(
  cards: ReaderCards,
  taskId: string,
): CardResolution | undefined {
  const saved = cards.newestResolutionForTask(taskId);
  if (!saved) return undefined;
  const { card } = saved;
  // Every body of one card says where it stands now, the version it closed on included.
  const standing = (body: string) => cards.threads.consents.body({ ...card, body });
  const resolved: CardResolution = {
    ...saved,
    card: { ...card, body: standing(card.body) },
    ...(saved.offer ? { offer: { ...saved.offer, body: standing(saved.offer.body) } } : {}),
  };
  if (!cards.threads.readerCard(card)) return resolved;
  const words = (text: string) => cards.threads.servedCardWords(card, text);
  const actions = (list: CardAction[]) =>
    list.map((action) => choiceWithAuthorWordsMarked(action, words));
  return {
    ...resolved,
    ...(resolved.answers ? { answers: answersWithAuthorWordsMarked(resolved.answers, words) } : {}),
    ...(resolved.carried ? { carried: carriedWithAuthorWordsMarked(resolved.carried, words) } : {}),
    card: {
      ...card,
      title: words(card.title),
      body: words(resolved.card.body),
      actions: actions(card.actions),
    },
    ...(resolved.offer
      ? {
          offer: {
            ...resolved.offer,
            title: words(resolved.offer.title),
            body: words(resolved.offer.body),
            actions: actions(resolved.offer.actions),
          },
        }
      : {}),
  };
}
