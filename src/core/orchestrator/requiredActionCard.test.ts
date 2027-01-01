import type { CaptainAction, RequiredAction } from "@shared/requiredActions";
import { TERMINAL_STEP_OP } from "@shared/terminalStep";
import { describe, expect, it } from "vitest";
import { type TerminalStepReads, terminalStepFor } from "../connection/terminalStepCompatibility";
import {
  REQUIRED_ACTION_HERE,
  REQUIRED_ACTION_TERMINAL,
  requiredActionCard,
} from "./requiredActionCard";

// The #399 plan (docs/required-actions.md, "A step that runs in your
// terminal"): a step's card draws its command whole in mono with Copy (the
// #501 plan: the block marked data-inf-copy, whose Copy the card frame draws), the
// computers where Run in Terminal opens it, its folder and version, and the
// button carries the step's task, generation and computers. INF-14990, the
// captain's choice "every step with a command also gets 'I ran it myself'":
// one completion button with those words beside Run in Terminal, whichever
// completes the step.

const COMMAND = "cd ~/nix-config\nsudo darwin-rebuild switch --flake '.#my-mac' && echo <done>";
const VERSION = "0123456789abcdef0123456789abcdef01234567";

function step(completion: RequiredAction["completion"]): CaptainAction {
  return {
    requirements: [
      {
        source: "source-1",
        offer: "offer-1",
        action: {
          id: "rebuild",
          target: "this Mac",
          title: "Rebuild this Mac's system",
          consequence: "Until then this Mac keeps its old system.",
          instructions: ["Press Run in Terminal and then Return."],
          criterion: "darwin-rebuild exits with status 0.",
          prerequisites: [],
          completion,
          terminal: {
            command: COMMAND,
            on: ["this-mac", "dev-1"],
            folder: "/Users/sam/nix-config",
            version: VERSION,
          },
        },
      },
    ],
    generation: 3,
    state: "ready",
    cardId: "card-rebuild",
    presentedGeneration: 3,
    activatedAt: 1,
  };
}

const NAMES: Record<string, string> = { "this-mac": "Studio", "dev-1": "Build box" };

function card(completion: RequiredAction["completion"]) {
  return requiredActionCard("task-1", step(completion), 10, {
    filedFrom: () => "INF-1",
    computerName: (id) => NAMES[id] ?? id,
  });
}

describe("a terminal step's card", () => {
  it("draws the command whole in mono, escaped, with Copy, where to press, its folder and version", () => {
    const { body } = card({ kind: "terminal" });
    expect(body).toContain(
      `<pre class="inf-mono" data-inf-copy>cd ~/nix-config\nsudo darwin-rebuild switch --flake '.#my-mac' &amp;&amp; echo &lt;done&gt;</pre>`,
    );
    expect(body).not.toContain("<button");
    expect(body).not.toContain("<script");
    expect(body).toContain(
      "Press Run here in Infinitary on a computer to run it in this card, or Run in Terminal on Studio, Build box.",
    );
    expect(body).toContain("In the folder /Users/sam/nix-config");
    expect(body).toContain(`At version ${VERSION}, with nothing uncommitted`);
    expect(body).toContain(
      "The step completes when the command exits with status 0, or when you choose I ran it myself.",
    );
    expect(body).not.toContain("Your confirmation runs nothing.");
  });

  it("makes Run in Terminal the default of a step its exit completes, with I ran it myself beside it", () => {
    const { actions } = card({ kind: "terminal" });
    const run = actions.find((action) => action.id === REQUIRED_ACTION_TERMINAL);
    expect(run).toMatchObject({ label: "Run in Terminal", default: true, variant: "primary" });
    expect(run?.effect).toEqual({
      kind: "host",
      op: TERMINAL_STEP_OP,
      arg: JSON.stringify({ task: "task-1", generation: 3, on: ["this-mac", "dev-1"] }),
    });
    const confirm = actions.find((action) => action.id === "confirm");
    expect(confirm).toMatchObject({ label: "I ran it myself", variant: "secondary" });
    expect(confirm?.default).toBeUndefined();
    expect(confirm?.effect).toEqual({
      kind: "host",
      op: "confirm-required-action",
      arg: "task-1:3",
    });
    expect(actions.map((action) => action.id)).toEqual([
      "defer",
      "failed",
      "confirm",
      REQUIRED_ACTION_TERMINAL,
      REQUIRED_ACTION_HERE,
    ]);
  });

  it("gives a step the captain confirms by hand the same one button, I ran it myself, as its default", () => {
    const { actions, body } = card({ kind: "manual", label: "I rebuilt it" });
    expect(actions.map((action) => [action.label, action.default === true])).toEqual([
      ["Not now", false],
      ["It failed", false],
      ["Run in Terminal", false],
      ["Run here", false],
      ["I ran it myself", true],
    ]);
    expect(body).toContain("Your confirmation runs nothing.");
  });
});

describe("a terminal step's card as each window and phone reads it", () => {
  // docs/required-actions.md, "The card": Run in Terminal only where it would
  // open, I ran it myself everywhere, so a step run by hand finishes from any of them.
  const WHERE: [string, TerminalStepReads, string[]][] = [
    [
      "Infinitary's window on a named computer",
      { reads: true, here: ["this-mac"], inCard: true },
      ["confirm", REQUIRED_ACTION_TERMINAL, REQUIRED_ACTION_HERE],
    ],
    [
      "a window on another computer",
      { reads: true, here: ["dev-9"], inCard: true },
      ["confirm", REQUIRED_ACTION_HERE],
    ],
    ["a phone", { reads: true, here: [] }, ["confirm"]],
    ["a window from before terminal steps", { reads: false, here: ["this-mac"] }, ["confirm"]],
  ];

  it.each(WHERE)("%s offers I ran it myself", (_where, reads, completing) => {
    const read = terminalStepFor(card({ kind: "terminal" }), reads) as ReturnType<typeof card>;
    expect(
      read.actions
        .filter((action) => action.id !== "defer" && action.id !== "failed")
        .map((action) => action.id),
    ).toEqual(completing);
    expect(read.actions.find((action) => action.id === "confirm")?.label).toBe("I ran it myself");
  });
});
