import type { DirectionBy } from "../../src/core/knowledge/directions";

/** What the dispatcher passes beside a saved direction whose exact words the captain's click confirmed. */
export const CONFIRMED: DirectionBy = {
  confirm: { from: "card", card: "card-fm-rule", title: "Keep this rule?" },
};
