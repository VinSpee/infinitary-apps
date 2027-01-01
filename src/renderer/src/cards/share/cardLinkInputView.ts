import type { CardLinkInput, CardLinkInputCounts } from "@shared/cardLinkInput";
import * as m from "@shared/i18n/messages.generated";
import { useEffect } from "react";
import { create } from "zustand";
import { useShellStore } from "../../app/store";
import { useSettingSave } from "../../settings/useSettingSave";

/**
 * How many votes and notes came in from each shared card's links (docs/card-links.md, "What came in from the link"),
 * read once a window first needs them and kept current by `inf:card-link-input`, which carries counts and never words.
 * A card's own words from its links are read only when its counts or From the link view draw them (`useCardLinkInput`).
 */
type Counts = Map<string, CardLinkInputCounts["cards"][number]>;

const useCountsStore = create<{ counts: Counts | null }>(() => ({ counts: null }));

const toMap = (counts: CardLinkInputCounts): Counts =>
  new Map(counts.cards.map((card) => [card.cardId, card]));

let following = false;

function follow(): void {
  if (following) return;
  following = true;
  try {
    window.infinitary.cardLinks.onInput((counts) =>
      useCountsStore.setState({ counts: toMap(counts) }),
    );
    void window.infinitary.cardLinks.inputCounts().then(
      (counts) => useCountsStore.setState({ counts: toMap(counts) }),
      () => {
        following = false;
      },
    );
  } catch {
    following = false;
  }
}

/** One card's counts, or undefined while it was never shared. */
export function useCardLinkCounts(
  cardId: string | undefined,
): CardLinkInputCounts["cards"][number] | undefined {
  useEffect(follow, []);
  return useCountsStore((s) => (cardId ? s.counts?.get(cardId) : undefined));
}

/** The view as Remove leaves it: the note and its replies gone, and the count without them. */
function withoutNote(view: CardLinkInput | null, noteId: string): CardLinkInput | null {
  const gone = [...(view?.now ?? []), ...(view?.earlier ?? [])].find((note) => note.id === noteId);
  if (!view || !gone) return view;
  const kept = (notes: CardLinkInput["now"]) => notes.filter((note) => note.id !== noteId);
  return {
    ...view,
    notes: Math.max(0, view.notes - 1 - gone.replies.length),
    now: kept(view.now),
    earlier: kept(view.earlier),
  };
}

/**
 * Everything that came in for one card, read again whenever its counts' revision moves, and null until read. Remove
 * takes a note away at the press (primitives/predicted-changes.md); `errors` says beside a note why it is back.
 */
export function useCardLinkNotes(cardId: string | undefined) {
  const revision = useCardLinkCounts(cardId)?.revision;
  const shared = cardId !== undefined && revision !== undefined;
  const { value, errors, refresh, send } = useSettingSave<CardLinkInput | null>(
    async () => (cardId ? window.infinitary.cardLinks.input(cardId) : null),
    m.cardShareRecoveryHint(),
    (words) => useShellStore.setState({ pressNotice: { card: cardId ?? null, words } }),
  );
  // The revision is not read here: a new one is what makes the view worth reading again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    if (shared) void refresh();
  }, [shared, cardId, revision, refresh]);
  return {
    input: shared && value?.cardId === cardId ? value : null,
    errors,
    remove: (noteId: string) =>
      send(
        async () => {
          if (!cardId) return;
          const answer = await window.infinitary.cardLinks.removeNote(cardId, noteId);
          if (!answer.ok) throw new Error(m.cardLinkNoteRemoveFailed());
        },
        (view) => withoutNote(view, noteId),
        noteId,
      ),
  };
}

/** What came in for one card, for a view that only draws it. */
export const useCardLinkInput = (cardId: string | undefined): CardLinkInput | null =>
  useCardLinkNotes(cardId).input;
