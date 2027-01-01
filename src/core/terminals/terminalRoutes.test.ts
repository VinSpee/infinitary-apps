import {
  TERMINAL_ENDED_ORDER,
  TERMINAL_TYPE_ORDER,
  type TerminalOrderChannel,
} from "@shared/terminals";
import { expect, it } from "vitest";
import type { PtyExit, PtyProcess } from "./pty";
import { answerTerminalOrder, TerminalRoutes } from "./terminalRoutes";
import { Terminals } from "./terminals";

// docs/terminals.md, "Where a terminal lives": a terminal on a computer that
// runs work is reached through the home, whatever its link does meanwhile.

/** A work computer's service holding `run-1`, and the home's way to it. */
async function workComputer() {
  const there = new Terminals();
  const typed: string[] = [];
  let write: (data: string) => void = () => {};
  let exit: (exit: PtyExit) => void = () => {};
  await there.open(
    "run-1",
    { cols: 40, rows: 5 },
    () =>
      ({
        write: (data: string) => typed.push(data),
        onData: (hear: typeof write) => (write = hear),
        onExit: (hear: typeof exit) => (exit = hear),
        resize: () => {},
        kill: () => {},
        pause: () => {},
        resume: () => {},
      }) as unknown as PtyProcess,
  );
  const link = { up: true };
  const asked: { channel: string; secret?: boolean }[] = [];
  const routes = new TerminalRoutes(
    new Terminals(),
    {
      ask: async (_id, channel, args, options) => {
        asked.push({ channel, secret: options?.secret });
        if (!link.up) throw new Error("out of reach");
        return answerTerminalOrder(there, channel as TerminalOrderChannel, args);
      },
    },
    () => true,
    5,
  );
  return {
    routes,
    typed,
    asked,
    link,
    write: (data: string) => write(data),
    exit: () => exit({ exitCode: 0 }),
  };
}

it("reads and types on a work computer, marking every order secret", async () => {
  const at = await workComputer();
  // Asked about a run it was never told of, it holds no way there.
  expect(await at.routes.read({ run: "run-1", after: 0, cols: 40, rows: 5, waitMs: 0 })).toEqual({
    state: "gone",
  });
  void at.routes.ended("dev-1", "run-1");
  at.write("Password:");
  expect(
    await at.routes.read({ run: "run-1", after: 0, cols: 40, rows: 5, waitMs: 0 }),
  ).toMatchObject({ state: "open", data: "Password:" });
  expect(await at.routes.type({ run: "run-1", data: "x" })).toEqual({ ok: true });
  await expect.poll(() => at.typed).toEqual(["x"]);
  expect(at.asked.map(({ channel }) => channel)).toContain(TERMINAL_TYPE_ORDER);
  expect(at.asked.every(({ secret }) => secret)).toBe(true);
});

it("asks again how a run ended until its computer is back in reach", async () => {
  const at = await workComputer();
  at.link.up = false;
  const ended = at.routes.ended("dev-1", "run-1");
  at.write("switched\r\n");
  at.exit();
  await expect.poll(() => at.asked.length).toBeGreaterThan(1);
  expect(at.asked.every(({ channel }) => channel === TERMINAL_ENDED_ORDER)).toBe(true);
  at.link.up = true;
  expect(await ended).toEqual({ status: "ran", exit: 0, output: "switched" });
});
