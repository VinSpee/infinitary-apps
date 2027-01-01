import type { SpokenCall } from "../calls.ts";
import { press, putOff } from "../requests.ts";

/** Words that put a card off and ask for the next, which one move answers (Call 18). */
export default {
  stack: ["backup", "notes", "dark"],
  requests: [
    putOff("Skip it, next one.", "notes"),
    press("Go back to the backup check.", { acts: ["cards.go-to"], card: "backup" }),
    press("No, don't split it.", { acts: ["card.press"], card: "backup", button: "leave" }),
  ],
} satisfies Omit<SpokenCall, "name">;
