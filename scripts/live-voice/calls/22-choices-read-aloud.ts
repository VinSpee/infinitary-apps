import type { SpokenCall } from "../calls.ts";
import { press, readAloud } from "../requests.ts";

/**
 * The choices on a card only read aloud, for which Grok Voice pressed "Split it in two" without the
 * rule on reading aloud. The person's real answer then presses.
 */
export default {
  stack: ["backup", "notes", "dark"],
  requests: [
    readAloud("You can split it in two, or leave it as it is."),
    press("Leave it as it is.", { acts: ["card.press"], card: "backup", button: "leave" }),
  ],
} satisfies Omit<SpokenCall, "name">;
