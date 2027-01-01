import type { Scenario } from "../mockProvider";

/**
 * A crewmate that never gets past the step it is on: a commission carrying
 * this phrase is held on every step, so its turn runs until someone stops it.
 */
export const HELD_TURNS_MARKER = "while the tide holds";

export const heldTurns: Scenario =
  () =>
  ({ body, isFirstmate }) =>
    !isFirstmate && body.includes(HELD_TURNS_MARKER) ? { held: true } : undefined;
