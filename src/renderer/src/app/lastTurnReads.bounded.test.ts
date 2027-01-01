import type { FirstmateTurnView } from "@shared/firstmateTurn";
import type { LastTurn, LastTurnReply } from "@shared/lastTurn";
import { afterEach, expect, it, vi } from "vitest";
import { useShellStore } from "./store";
import { resetShell, settle } from "./storeTestKit";

// Intent (INF-24704): "after the captain interrupts the first mate and presses Try again, the first
// mate's answer always appears beside the message in the window."
//
// 1. Once everything sent has arrived, the newest message shows the answer its home keeps for it.
// 2. A line the window has heard never gives way to what the home kept before that line.
//
// Bounded check: every order of up to STEPS steps of one home and one window, on the window's own
// store. The home's pushes arrive in the order sent; a read's answer comes on a queue of its own, so
// it can pass a push sent before it or land after one sent later (docs/architecture.md, section 17).
// Not reached: a new message sent meanwhile, the older round's line, a message taken back or
// replaced, and a read that fails.

const STEPS = 7;
/**
 * Both starts together, so a step that stops being offered shows. A Try again answered here takes the
 * message's mark off at once, so no second press of it is offered while its read is out.
 */
const CASES = 6_044;

const INTERRUPTED: LastTurnReply = { text: "Interrupted", interrupted: true };

/** The newest message as the home keeps it, numbered by the home's change that made it so. */
type Kept = { at: number; askId: string; reply: LastTurnReply | null };
type Read = { kept?: Kept; land: (turn: LastTurn) => void };

const turnOf = ({ askId, reply }: Kept): LastTurn => ({
  askId,
  you: `Message ${askId}`,
  reply,
  previous: null,
});

/** One home and one window, which either shows the interrupted message or is still opening on it. */
function begin(start: "shown" | "opening") {
  const store = useShellStore.getState;
  const history: Kept[] = [{ at: 0, askId: "1", reply: INTERRUPTED }];
  const kept = () => history.at(-1) as Kept;
  const pushes: (() => void)[] = [];
  const reads: Read[] = [];
  let running = false;
  let turns = 0;
  /** The home's change the newest line the window has heard told of. */
  let heardAt = 0;

  const change = (next: Partial<Kept>) => history.push({ ...kept(), ...next, at: history.length });
  const tellTurn = (turn: FirstmateTurnView | null) =>
    pushes.push(() => store().applyFirstmateTurn(turn));
  const turnStarts = () => {
    running = true;
    turns += 1;
    tellTurn({ id: `turn-${turns}`, offered: true });
  };
  const turnEnds = (reply: LastTurnReply) => {
    running = false;
    change({ reply });
    const { at, askId } = kept();
    pushes.push(() => {
      heardAt = at;
      store().applyEvent({ type: "firstmate_reply", askId, ...reply });
    });
    tellTurn(null);
  };
  const tryAgain = () => {
    if (kept().reply?.interrupted !== true) return "gone" as const;
    change({ reply: null });
    turnStarts();
    return "trying" as const;
  };

  vi.stubGlobal("window", {
    infinitary: {
      conversation: {
        lastTurn: () => new Promise<LastTurn>((land) => reads.push({ land })),
        tryAgain: async () => ({ outcome: tryAgain() }),
      },
    },
  });
  resetShell();
  if (start === "shown") useShellStore.setState({ lastTurn: turnOf(kept()) });
  else void store().loadLastTurn();

  const answerRead = (read: Read | undefined) => {
    if (read) read.kept = kept();
  };
  const land = (read: Read | undefined) => {
    if (!read?.kept) return;
    reads.splice(reads.indexOf(read), 1);
    read.land(turnOf(read.kept));
  };
  const arrive = () => pushes.shift()?.();
  const answered = () => reads.filter((read) => read.kept);

  /** Every step that can come next; one that would change nothing is left out. */
  const steps = (): [name: string, take: () => void][] => {
    const waits = kept().reply?.interrupted === true;
    const next: [string, () => void][] = [];
    const shown = store().lastTurn?.reply?.interrupted === true;
    // A press after another one changes nothing at the home, so one more read out is enough of them.
    if (shown && (waits || reads.length < 2))
      next.push(["Try again pressed here", () => void store().tryAgain(kept().askId)]);
    if (waits) next.push(["Try again pressed in another window", tryAgain]);
    if (running) next.push(["the home answers", () => turnEnds({ text: `Answer ${turns}` })]);
    if (running) next.push(["the turn is interrupted", () => turnEnds(INTERRUPTED)]);
    if (pushes.length > 0) next.push(["the next push arrives", arrive]);
    const unread = reads.find((read) => !read.kept);
    if (unread) next.push(["the home reads for the oldest read", () => answerRead(unread)]);
    const [oldest, ...newer] = answered();
    if (oldest) next.push(["the oldest answer lands", () => land(oldest)]);
    if (newer.length > 0) next.push(["the newest answer lands", () => land(newer.at(-1))]);
    return next;
  };

  /** The newest of the home's changes that what the window shows can come from. */
  const shownAt = () => {
    const turn = store().lastTurn;
    return turn
      ? (history.findLast((one) => one.askId === turn.askId && one.reply?.text === turn.reply?.text)
          ?.at ?? -1)
      : undefined;
  };

  return {
    steps,
    check: (path: string) => {
      const at = shownAt();
      if (at !== undefined) expect(at, path).toBeGreaterThanOrEqual(heardAt);
    },
    /** Everything sent arrives, the oldest read last. */
    settleDown: async (path: string) => {
      while (pushes.length > 0) {
        arrive();
        await settle();
      }
      for (let rounds = 0; reads.length > 0; rounds += 1) {
        expect(rounds, `${path}: the window stops asking`).toBeLessThan(20);
        const read = reads.at(-1);
        if (read && !read.kept) answerRead(read);
        land(read);
        await settle();
      }
      if (kept().reply) expect(store().lastTurn, path).toMatchObject({ reply: kept().reply });
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetShell();
});

it("shows the answer the home keeps, however late a read of the last turn lands", async () => {
  let cases = 0;
  const run = async (start: "shown" | "opening", taken: readonly number[]): Promise<void> => {
    const play = begin(start);
    const names: string[] = [`window ${start}`];
    for (const choice of taken) {
      const [name, take] = play.steps()[choice] as [string, () => void];
      names.push(name);
      take();
      await settle();
      play.check(names.join(", "));
    }
    const width = taken.length < STEPS ? play.steps().length : 0;
    await play.settleDown(names.join(", "));
    cases += 1;
    for (let choice = 0; choice < width; choice += 1) await run(start, [...taken, choice]);
  };
  await run("shown", []);
  await run("opening", []);
  expect(cases).toBe(CASES);
});
