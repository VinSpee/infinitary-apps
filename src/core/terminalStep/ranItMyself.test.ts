import type { DeviceView } from "@shared/devices";
import type { RequiredAction } from "@shared/requiredActions";
import type { TerminalStepResult } from "@shared/terminalStep";
import { describe, expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { asAView } from "../askedFromAView";
import { TERMINAL_STEP } from "../connection/terminalStepCompatibility";
import { REQUIRED_ACTION_TERMINAL } from "../orchestrator/requiredActionCard";
import type { TypedWake } from "../orchestrator/wakes";
import { seedTask } from "../tasks/seedTask";
import { startTerminalSteps } from "./startTerminalSteps";

// INF-14990, the captain's choice "every step with a command also gets 'I ran
// it myself', in every window. ... With the button, the app takes their word
// instead of the command's result" (docs/required-actions.md, "A step that
// runs in your terminal"). The rule: however a Run in Terminal ends, and
// whichever comes first, its end or the captain's I ran it myself, the step
// finishes once: on the run's exit 0 when that came first, otherwise on the
// captain's word, which the record keeps with no run on it; its card ends
// down, and the first mate hears a failed run only while the step was open.
//
// This bounded check runs every case on the real task record, card stack and
// Run in Terminal: both orders of the press and the run's end, and each way a
// run ends. The press comes from the home's window, in front of none of the
// step's computers, as a window where Run in Terminal never shows.

fakeCrewTimersEachTest();

const BUILD_BOX = { id: "dev-1", name: "Build box", kind: "work", system: "macos" };

const REBUILD: RequiredAction = {
  id: "rebuild",
  target: "the build box",
  title: "Rebuild the build box's system",
  consequence: "Until then the build box keeps its old system.",
  instructions: ["Press Run in Terminal and then Return."],
  criterion: "darwin-rebuild exits with status 0.",
  prerequisites: [],
  completion: { kind: "terminal" },
  terminal: { command: "sudo darwin-rebuild switch --flake .#build-box", on: [BUILD_BOX.id] },
};

type Order = "press, end" | "end, press";
type Outcome =
  | "exit 0"
  | "exit 3"
  | "closed before Return"
  | "typed before Return"
  | "folder missing"
  | "no terminal"
  | "lost to a restart";
const ORDERS: readonly Order[] = ["press, end", "end, press"];
const RESULTS: Record<Exclude<Outcome, "lost to a restart">, TerminalStepResult> = {
  "exit 0": { status: "ran", exit: 0, output: "switched" },
  "exit 3": { status: "ran", exit: 3, output: "error: flake input missing" },
  "closed before Return": { status: "not-run", reason: "closed" },
  "typed before Return": { status: "not-run", reason: "declined" },
  "folder missing": { status: "not-run", reason: "folder-missing" },
  "no terminal": { status: "no-terminal" },
};
const OUTCOMES: readonly Outcome[] = [...(Object.keys(RESULTS) as Outcome[]), "lost to a restart"];

/** The rule above, worked out from the case alone. */
function expected(order: Order, outcome: Outcome) {
  const runFirst = order === "end, press";
  return {
    ran: runFirst && outcome === "exit 0",
    // The terminal-step wake: a non-zero exit or a folder that was not ready, heard while open.
    wakes: runFirst && (outcome === "exit 3" || outcome === "folder missing") ? 1 : 0,
    // After the captain's word, a run that ended says how; one that told nothing says nothing.
    linesAfterPress:
      runFirst || outcome === "no terminal" || outcome === "lost to a restart" ? 0 : 1,
  };
}

async function stepOnTheBuildBox() {
  const h = setup(fakeCrewmate());
  const wakes: TypedWake[] = [];
  let finish: (result: TerminalStepResult) => void = () => {};
  const terminalSteps = () =>
    startTerminalSteps({
      homeName: () => "Studio",
      tasks: h.tasks,
      supervisor: h.supervisor,
      devices: { list: () => [BUILD_BOX as unknown as DeviceView] },
      workDevices: {
        // The build box's terminal: its result arrives when the case says how the run ended.
        ask: () => new Promise((resolve) => (finish = resolve)),
        version: () => ({ contract: "1.0.0", takesWork: true, changes: [TERMINAL_STEP] }),
        inReach: () => true,
      },
      standIns: {},
      terminals: {
        start: async () => ({ status: "no-terminal" }),
        ended: async () => ({ status: "unknown" }),
      },
      tell: (wake) => wakes.push(wake),
    });
  terminalSteps();
  seedTask(h.tasks, { id: "nix-source", title: "Add a flake input", status: "completed" });
  h.tasks.delivery.declareRequiredActions(
    "nix-source",
    { cardId: "card-nix-1", offerId: "offer-1", actions: [REBUILD] },
    true,
  );
  const step = h.tasks.listOpen().find((row) => row.delivery?.captainAction);
  if (!step) throw new Error("the step filed no task");
  const card = () => h.cardStore.listOpen().find((shown) => shown.taskId === step.id);
  const record = () => {
    const row = h.tasks.get(step.id);
    if (!row) throw new Error("the step is gone");
    return row;
  };
  const cardId = record().delivery?.captainAction?.cardId ?? "";
  const lines = () => h.cardStore.messages(cardId).length;
  const sweep = () => h.supervisor.watch.sweepGates(Date.now());
  await sweep();
  const shown = card();
  if (!shown) throw new Error("the step's card did not go up");
  // The captain presses Run in Terminal in the window on the build box.
  asAView(() => h.supervisor.cardActions.act(shown.id, REQUIRED_ACTION_TERMINAL), {
    view: BUILD_BOX.id,
  });
  await tick();
  const end = async (outcome: Outcome) => {
    // A restart's result never arrives: the next start finds the run still out.
    if (outcome === "lost to a restart") terminalSteps();
    else finish(RESULTS[outcome]);
    await tick();
  };
  // I ran it myself, from the home's window, on the step's card as it is up now.
  const press = () => {
    const up = card();
    if (!up) throw new Error("the step's card is not up to press");
    expect(up.actions.find((action) => action.id === "confirm")?.label).toBe("I ran it myself");
    h.supervisor.cardActions.act(up.id, "confirm");
  };
  return { h, step, card, record, lines, sweep, end, press, wakes };
}

const CASES = ORDERS.flatMap((order) => OUTCOMES.map((outcome) => ({ order, outcome })));

describe("I ran it myself around a Run in Terminal (bounded check)", () => {
  it.each(CASES)("$order, with the run $outcome", async ({ order, outcome }) => {
    const f = await stepOnTheBuildBox();
    expect(f.record().delivery?.captainAction?.opened?.computer).toBe(BUILD_BOX.id);
    let pressedAt = -1;
    if (order === "press, end") {
      // Show the card while the run is out, as Tasks' Show the card does.
      f.h.supervisor.cards.presentRequiredAction(f.step.id);
      f.press();
      pressedAt = f.lines();
      expect(f.record().status).toBe("done");
      await f.end(outcome);
      await f.sweep();
    } else {
      await f.end(outcome);
      await f.sweep();
      // Exit 0 already finished the step and took its card down: there is nothing to press.
      if (f.record().status === "open") {
        f.press();
        pressedAt = f.lines();
      }
    }

    const want = expected(order, outcome);
    const action = f.record().delivery?.captainAction;
    expect(f.record().status).toBe("done");
    expect(action?.state).toBe("confirmed");
    expect(action?.ran !== undefined).toBe(want.ran);
    expect(action?.opened).toBeUndefined();
    expect(f.card()).toBeUndefined();
    expect(f.wakes.filter((wake) => wake.facts.kind === "terminal-step")).toHaveLength(want.wakes);
    if (pressedAt >= 0) expect(f.lines() - pressedAt).toBe(want.linesAfterPress);
  });
});
