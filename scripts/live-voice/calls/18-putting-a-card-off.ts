import type { SpokenCall } from "../calls.ts";
import { press, putOff } from "../requests.ts";

/**
 * Words that put a card off, each opening a call of its own (Calls 18 to 21) on a card nothing has
 * answered yet: without the rule on putting a card off, Grok Voice pressed the card's decline
 * button for them, and a card closed by one request would hide what the next one does. The card
 * goes aside or the next one shows, never both. A real answer to the same card then still presses.
 */
export default {
  stack: ["backup", "notes", "dark"],
  requests: [
    putOff("Let's skip this one for now.", "notes"),
    press("Go back to the backup check.", { acts: ["cards.go-to"], card: "backup" }),
    press("Leave it as it is.", { acts: ["card.press"], card: "backup", button: "leave" }),
  ],
} satisfies Omit<SpokenCall, "name">;
