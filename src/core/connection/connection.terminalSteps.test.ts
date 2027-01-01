import { cardSchema } from "@shared/cards";
import type { CaptainAction } from "@shared/requiredActions";
import { describe, expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import {
  REQUIRED_ACTION_HERE,
  REQUIRED_ACTION_TERMINAL,
  requiredActionCard,
} from "../orchestrator/requiredActionCard";
import { CONTRACT_CHANGES, changesWithout } from "./contractChanges";

// INF-15578's plan, part terminal-once: the home rewrites a push's terminal
// steps once per set of reads instead of once per window, and what each
// window reads stays as it was (docs/required-actions.md, "A step that runs
// in your terminal"): Run in Terminal only in a window in front of a computer
// the step names, and for a window from before the change, each step as one
// the captain confirms by hand, its command the last instruction.

const COMMAND = "sudo darwin-rebuild switch --flake .#my-mac";

/** A crewmate's card asking for a step on `on`, as the card store keeps one. */
function terminalCard(on: string[]) {
  const action = {
    id: "rebuild",
    target: "the build Mac",
    title: "Rebuild the build Mac's system",
    consequence: "Until then the build Mac keeps its old system.",
    instructions: ["Press Run in Terminal and then Return."],
    criterion: "darwin-rebuild exits with status 0.",
    prerequisites: [],
    completion: { kind: "terminal" as const },
    terminal: { command: COMMAND, on },
  };
  const step: CaptainAction = {
    requirements: [{ source: "source-1", offer: "offer-1", action }],
    generation: 3,
    state: "ready",
    cardId: "card-rebuild",
    presentedGeneration: 3,
    activatedAt: 1,
  };
  return cardSchema.parse({
    ...requiredActionCard("task-1", step, 1000),
    requiredActions: [action],
  });
}

type Pushed = {
  actions: { id: string }[];
  requiredActions?: { instructions: string[]; completion: unknown; terminal?: unknown }[];
};

describe("a terminal step pushed to windows that read it differently", () => {
  it("gives each window its own frame, live and on catch-up, and the window it leaves alone the card as written", async () => {
    const at = await home();
    const named = await at.join();
    const other = await at.join();
    const current = { changes: CONTRACT_CHANGES.names };
    const older = { changes: changesWithout("terminal-step") };
    const inFront = await connectClient(named, current);
    const elsewhere = await connectClient(other, current);
    const before = await connectClient(other, older);
    const card = terminalCard([named.deviceId]);
    const cards = (client: typeof inFront, after = 0) =>
      client
        .push((push) => push.channel === "inf:cards" && push.seq > after)
        .then((push) => push.payload as Pushed[]);

    at.events.emit("inf:cards", [card]);
    const [inFrontRead, elsewhereRead, beforeRead] = await Promise.all([
      cards(inFront),
      cards(elsewhere),
      cards(before),
    ]);
    expect(inFrontRead).toEqual([card]);
    const withoutRun = card.actions.filter((action) => action.id !== REQUIRED_ACTION_TERMINAL);
    expect(withoutRun.length).toBe(card.actions.length - 1);
    // Elsewhere, Run here takes its place as the usual choice; a window from before gets neither.
    expect(elsewhereRead).toEqual([
      {
        ...card,
        actions: withoutRun.map((action) =>
          action.id === REQUIRED_ACTION_HERE
            ? { ...action, variant: "primary", default: true }
            : action,
        ),
      },
    ]);
    expect(beforeRead[0]?.actions).toEqual(
      withoutRun.filter((action) => action.id !== REQUIRED_ACTION_HERE),
    );
    expect(beforeRead[0]?.requiredActions?.[0]).toMatchObject({
      instructions: ["Press Run in Terminal and then Return.", COMMAND],
      completion: { kind: "manual", label: "I ran it myself" },
    });
    expect(beforeRead[0]?.requiredActions?.[0]).not.toHaveProperty("terminal");

    // The two that read it differently miss the next push and catch up on it.
    const cursors = [elsewhere.cursor(), before.cursor()] as const;
    await Promise.all([elsewhere.close(), before.close()]);
    at.events.emit("inf:cards", [card]);
    expect(await cards(inFront, inFront.cursor().seq)).toEqual([card]);
    const [elsewhereBack, beforeBack] = await Promise.all([
      connectClient(other, { ...current, cursor: cursors[0] }),
      connectClient(other, { ...older, cursor: cursors[1] }),
    ]);
    expect(elsewhereBack.welcome.catchUp).toBe("replay");
    expect(beforeBack.welcome.catchUp).toBe("replay");
    expect(await cards(elsewhereBack)).toEqual(elsewhereRead);
    expect(await cards(beforeBack)).toEqual(beforeRead);
    await Promise.all([inFront.close(), elsewhereBack.close(), beforeBack.close()]);
  });
});
