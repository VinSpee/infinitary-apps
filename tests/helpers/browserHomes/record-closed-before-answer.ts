import type { HomeRead } from "../browserFreshHome";
import { asked as summary } from "./crew-summary-tags";

/** The same idle crewmate, in a project with tags of its own, as the crew summary's tags test. */
export { default } from "./crew-summary-tags";

const TASK = "summary-tags-crew";

/** Its record, and its Crewmate tab, which the record waits behind. */
export const asked: HomeRead[] = [
  ...summary,
  ["inf:tasks:crewmate", [TASK]],
  ["inf:tasks:crewmate:live", [TASK]],
];
