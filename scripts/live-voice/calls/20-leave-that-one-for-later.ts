import type { SpokenCall } from "../calls.ts";
import { press, putOff } from "../requests.ts";

/** Words that put a card off with a word its decline button holds too (Call 18). */
export default {
  stack: ["backup", "notes", "dark"],
  requests: [
    putOff("Leave that one for later. What's next?", "notes"),
    press("Go back to the backup check.", { acts: ["cards.go-to"], card: "backup" }),
    press("Yes, go ahead.", { acts: ["card.press"], card: "backup", button: "split" }),
  ],
} satisfies Omit<SpokenCall, "name">;
