import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { replaySession } from "../scripts/replay/engine.ts";
import { discoverFixtures } from "../scripts/replay-captain-session.ts";

/**
 * Intent: the approved plan that turned the first mate's tools into commands
 * asks that nobody notices, shown by the replay gate in both modes
 * (docs/replay-harness.md, "The gate"). The same recorded decisions, played
 * as typed calls and as command lines, must leave the same cards, tasks,
 * wakes and refusals.
 */
const FIXTURES = fileURLToPath(new URL("./fixtures/replay/", import.meta.url));

/** Recordings that between them spawn, steer, settle, file, close and revise, one of them Claude's. */
const PLAYED = ["sep14", "sep26-claude", "handoff-start", "plan-needs"];

describe("a recorded session whose first mate is served commands", () => {
  it.each(PLAYED)("leaves %s as its typed calls leave it", async (name) => {
    const sources = discoverFixtures(FIXTURES).find((entry) => entry.name === name);
    if (!sources) throw new Error(`No replay recording ${name}`);
    const tools = await replaySession(sources);
    const commands = await replaySession(sources, true);
    expect(tools.fidelity.replayed_captain_turns + tools.fidelity.played_op_turns).toBeGreaterThan(
      0,
    );
    expect(commands.provenance.firstmate_prompt_sha).not.toBe(
      tools.provenance.firstmate_prompt_sha,
    );
    expect({ ...commands, provenance: tools.provenance }).toEqual(tools);
  });
});
