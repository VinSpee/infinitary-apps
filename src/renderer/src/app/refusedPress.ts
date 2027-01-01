import { ANYTHING_ELSE_ANSWER, type CardAnswer, type CardQuestion } from "@shared/cardAnswers";
import type { FieldHeld } from "./cardActions";
import type { ShellState } from "./store";

/** What a card's press carried. */
export type CarriedPress = {
  /** The words in the card's one field. */
  words: string;
  /** What else waited in that field. */
  held?: FieldHeld | undefined;
  answers?: readonly CardAnswer[] | undefined;
  /** What the body asked, whose wording names each pick; one it never worded goes by its name. */
  questions?: readonly CardQuestion[] | undefined;
};

/**
 * The picks the person made, the parts they noted and the words they wrote, as a message reads
 * them. The phones write the same (`Fixtures/RefusedPress.json`). An answer that holds nothing,
 * such as the mark that a text is open (`OPENED_TEXT_ANSWER`), is no pick.
 */
export function asMessage({ words, held, answers, questions }: CarriedPress): string {
  const under = (head: string, lines: readonly string[]) =>
    [head, ...lines.map((line) => `- ${line}`)].join("\n");
  const picks = (answers ?? []).flatMap((answer) => {
    if (!answer.changed || answer.name === ANYTHING_ELSE_ANSWER) return [];
    const picked = answer.values.map((value, at) => answer.labels?.[at] || value);
    const lines = [...picked, answer.written ?? ""].filter(Boolean);
    const asked = questions?.find(({ name }) => name === answer.name)?.prompt ?? answer.name;
    return lines.length > 0 ? [under(asked, lines)] : [];
  });
  const notes = (held?.notes ?? []).map((note) =>
    under(`"${note.excerpt}"`, note.comment ? [note.comment] : []),
  );
  return [...picks, ...notes, words.trim()].filter(Boolean).join("\n\n");
}

/**
 * A refused press whose question is gone, or whose card asks another one now (outside issue
 * #2901): what it carried goes in the message box, ahead of what is being written there, and the
 * line under the box says why.
 */
export function backInMessageBox(
  s: Pick<ShellState, "inputText" | "inputCaret" | "pastes" | "attachedFiles" | "attachments">,
  press: CarriedPress,
  why: string,
): Partial<ShellState> {
  const back = asMessage(press);
  const lead = back && s.inputText ? `${back}\n\n` : back;
  const { pastes = [], files = [], images = [] } = press.held ?? {};
  return {
    inputText: lead + s.inputText,
    inputCaret: s.inputCaret === null ? null : s.inputCaret + lead.length,
    pastes: [...pastes, ...s.pastes],
    attachedFiles: [...files, ...s.attachedFiles],
    attachments: [...images, ...s.attachments],
    pressNotice: { card: null, words: why },
  };
}
