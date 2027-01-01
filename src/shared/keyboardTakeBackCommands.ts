import * as m from "./i18n/messages.generated.ts";
import { type KeyboardCommand, searchWords } from "./keyboardCommandShape.ts";

/**
 * The commands that take back what the person just sent or chose, listed in
 * `KEYBOARD_COMMANDS` (./keyboardCommands.ts), whose rule on ids holds here.
 */
export const TAKE_BACK_COMMANDS = {
  // The undo key takes a waiting choice back too, but only while one waits, so it is no
  // command's own key (docs/keyboard.md, "The undo key").
  "cards.undo": {
    get label() {
      return m.commandCardsUndo();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "edit",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsUndoWords());
    },
  },
  // Taking back the newest message within a minute of sending it
  // (docs/composer.md "The last turn"): chosen by name, with no default key.
  "message.take-back": {
    get label() {
      return m.commandMessageTakeBack();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "close",
    keys: [],
    get searchWords() {
      return searchWords(m.commandMessageTakeBackWords());
    },
  },
} as const satisfies Record<string, KeyboardCommand>;
