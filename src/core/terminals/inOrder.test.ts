import { TerminalReader } from "@shared/terminalReader";
import type { TerminalChunk, TerminalSize } from "@shared/terminals";
import headless from "@xterm/headless";
import { expect, it } from "vitest";
import type { PtyExit, PtyProcess } from "./pty";
import { Terminals } from "./terminals";

// The rule (docs/terminals.md, "Nothing lost, nothing twice"): every window
// shows what the shell wrote, in order, with nothing lost or repeated up to
// the lines kept, across any drops and reconnects. Every order of the steps
// below, up to STEPS of them, runs on the real service log, kept screen and
// window reader; the expected screen is one plain terminal that was there for all of it.

const STEPS = 5;
/** Orders played side by side: each holds four terminals. */
const AT_ONCE = 100;
const NARROW = { cols: 7, rows: 3 };
const WIDE = { cols: 11, rows: 3 };

const ACTS = [
  "writes a line",
  "writes half a color",
  "writes its other half",
  "sizes",
  "asks",
  "hears",
  "hears twice",
  "loses the answer",
  "loads again",
] as const;
type Act = (typeof ACTS)[number];

function* orders(steps: number, inFlight = 0): Generator<Act[]> {
  yield [];
  if (!steps) return;
  for (const act of ACTS) {
    if (!inFlight && (act.startsWith("hears") || act.startsWith("loses"))) continue;
    const left =
      inFlight + (act === "asks" ? 1 : act === "hears" || act === "loses the answer" ? -1 : 0);
    for (const rest of orders(steps - 1, left)) yield [act, ...rest];
  }
}

function drawn(size: TerminalSize) {
  const terminal = new headless.Terminal({ ...size, scrollback: 100, allowProposedApi: true });
  return {
    dispose: () => terminal.dispose(),
    draw: (data: string) => new Promise<void>((done) => terminal.write(data, done)),
    /** Sized once what came before is drawn. */
    size: ({ cols, rows }: TerminalSize) => terminal.write("", () => terminal.resize(cols, rows)),
    /** Each line as written, whatever the width wrapped it at, with each character's color. */
    text: () => {
      const buffer = terminal.buffer.active;
      const lines: string[] = [];
      for (let row = 0; row < buffer.length; row++) {
        const line = buffer.getLine(row);
        let text = "";
        for (let at = 0; at < terminal.cols; at++) {
          const cell = line?.getCell(at);
          if (cell?.getChars()) text += `${cell.getChars()}${cell.getFgColor()}`;
        }
        if (line?.isWrapped) lines[lines.length - 1] += text;
        else lines.push(text);
      }
      return lines.join("\n").trimEnd();
    },
  };
}

function shell() {
  let write = (_: string) => {};
  let exit = (_: PtyExit) => {};
  const process: PtyProcess = {
    onData: (hear) => {
      write = hear;
    },
    onExit: (hear) => {
      exit = hear;
    },
    write: () => {},
    resize: () => {},
    pause: () => {},
    resume: () => {},
    kill: () => {},
  };
  return { process, write: (text: string) => write(text), exit: () => exit({ exitCode: 0 }) };
}

function view(terminals: Terminals) {
  let reader = new TerminalReader(NARROW);
  let screen = drawn(NARROW);
  const ask = () => terminals.read(reader.next("run", 0));
  const hear = async (answer: TerminalChunk) => {
    if (answer.state === "gone") throw new Error("the terminal is gone");
    const next = reader.take(answer);
    if (!next) return;
    screen.size(next);
    await screen.draw(next.data);
  };
  return {
    ask,
    hear,
    dispose: () => screen.dispose(),
    reload: () => {
      screen.dispose();
      reader = new TerminalReader(NARROW);
      screen = drawn(NARROW);
    },
    /** Reads on until the shell's end is heard. */
    rest: async () => {
      for (let reads = 0; reads < 50; reads++) {
        await new Promise(setImmediate);
        const answer = await ask();
        await hear(answer);
        if (answer.state === "ended") return screen.text();
      }
      throw new Error("the end never came");
    },
  };
}

async function play(acts: readonly Act[], logChars: number, atOnce: boolean) {
  // Room for one color and a line before the oldest goes, so short orders reach a snapshot too.
  const terminals = new Terminals({ logChars, chunkChars: 3 });
  const { process, write, exit } = shell();
  await terminals.open("run", NARROW, () => process);
  const all = drawn(NARROW);
  const window = view(terminals);
  const inFlight: TerminalChunk[] = [];
  let size = NARROW;
  let line = 0;
  const wrote = async (text: string) => {
    write(text);
    const seen = all.draw(text);
    if (!atOnce) await seen;
  };
  for (const act of acts) {
    if (act === "writes a line") await wrote(`${line++}bcdefghi\r\n`);
    else if (act === "writes half a color") await wrote("\x1b[3");
    else if (act === "writes its other half") await wrote("1mx");
    else if (act === "sizes") {
      size = size === NARROW ? WIDE : NARROW;
      terminals.resize("run", size);
      all.size(size);
    } else if (act === "asks") inFlight.push(await window.ask());
    else if (act === "loads again") window.reload();
    else if (act === "hears twice") await window.hear(inFlight[0] as TerminalChunk);
    else {
      const answer = inFlight.shift() as TerminalChunk;
      if (act === "hears") await window.hear(answer);
    }
  }
  await wrote("end");
  exit();
  const ended = await terminals.ended("run");
  const late = view(terminals);
  const shown = { window: await window.rest(), late: await late.rest() };
  const expected = all.text();
  for (const open of [terminals, window, late, all]) open.dispose();
  return { shown, expected, ended };
}

it.each([
  ["with the log long enough", 1_000_000, false],
  // Each ask then comes before the kept screen has drawn what was just written.
  ["with the log already dropping its oldest", 12, true],
])(
  "shows every window what the shell wrote, in order, once, %s",
  async (_, logChars, atOnce) => {
    const every = [...orders(STEPS)];
    expect(every.length).toBeGreaterThan(10_000);
    for (let at = 0; at < every.length; at += AT_ONCE)
      await Promise.all(
        every.slice(at, at + AT_ONCE).map(async (acts) => {
          const { shown, expected } = await play(acts, logChars, atOnce);
          expect(shown, acts.join(", ")).toEqual({ window: expected, late: expected });
        }),
      );
  },
  120_000,
);

it("gives a window that comes late the last 10,000 lines", async () => {
  const terminals = new Terminals({ logChars: 20_000 });
  const { process, write, exit } = shell();
  await terminals.open("run", { cols: 20, rows: 5 }, () => process);
  for (let line = 1; line <= 12_000; line++) write(`line ${line}\r\n`);
  exit();
  await terminals.ended("run");
  const answer = await terminals.read(new TerminalReader(NARROW).next("run", 0));
  if (answer.state === "gone" || !answer.snapshot) throw new Error("no snapshot");
  const lines = answer.data.split("\r\n").filter((line) => line.startsWith("line "));
  expect([lines.at(-1), lines.length]).toEqual(["line 12000", 10_004]);
  terminals.dispose();
});
