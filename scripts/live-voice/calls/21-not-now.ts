import type { SpokenCall } from "../calls.ts";
import { putOff } from "../requests.ts";

/** "Not now." on a card whose decline button says "Not for now" (Call 18). */
export default {
  stack: ["export", "notes", "dark"],
  requests: [putOff("Not now.", "notes")],
} satisfies Omit<SpokenCall, "name">;
