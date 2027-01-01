/**
 * A home's real record and the computers that keep a copy of it, for the
 * stream's own tests: real SQLite logs and files in scratch folders, the
 * orders crossing as JSON as they do over the connection.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  STANDBY_APPLY_ORDER,
  STANDBY_HELLO_ORDER,
  STANDBY_LACKS_ORDER,
  type StandbyOrderChannel,
  type StandbyView,
} from "@shared/standby";
import Database from "better-sqlite3";
import { expect, vi } from "vitest";
import { DeviceOutOfReachError } from "../../src/core/connection/connection";
import { STANDBY_COPY, STANDBY_DIR, StandbyKeeper } from "../../src/core/standby/keeper";
import { StandbyStream, type StandbyStreamHost } from "../../src/core/standby/stream";
import { openDatabase } from "../../src/core/storage/db";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "./scratchDirs";

export type Home = {
  userData: string;
  db: ReturnType<typeof openDatabase>;
  tasks: TaskService;
  knowledge: Database.Database;
};

const opened: { close: () => void }[] = [];
/** Closes, newest first, whatever a test opened through `closeLater` and every stream it started. */
export function closeOpened(): void {
  for (const each of opened.splice(0).reverse()) each.close();
}
export function closeLater(each: { close: () => void }): void {
  opened.push(each);
}

export function home(): Home {
  const userData = scratchDir("infinitary-standby-home-");
  const db = openDatabase(userData);
  mkdirSync(join(userData, "knowledge"), { recursive: true });
  const knowledge = new Database(join(userData, "knowledge", "knowledge.db"));
  knowledge.pragma("journal_mode = WAL");
  knowledge.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)");
  mkdirSync(join(userData, "crewmates", "t1"), { recursive: true });
  writeFileSync(join(userData, "crewmates", "t1", "transcript.jsonl"), '{"line":1}\n');
  mkdirSync(join(userData, "devices"), { recursive: true });
  writeFileSync(join(userData, "devices", "devices.json"), "[]\n");
  return { userData, db, tasks: new TaskService({ db }), knowledge };
}

export type Computer = {
  id: string;
  workDir: string;
  keeper: StandbyKeeper;
  reach: boolean;
  asks: string[];
  /** The next apply is applied there, and its answer never reaches the home. */
  loseApplyAnswer?: boolean;
  /** Every order fails there with something other than being out of reach. */
  failing?: boolean;
  /** Its version is from before `standby-copy-packs`. */
  older?: boolean;
  /** The first order is answered only once another is on its way, which only a window of several orders sends. */
  holdFirst?: boolean;
  /** Each order as the computer heard it. */
  orders: { channel: string; args: unknown }[];
  /** Orders on their way there now, each from the moment it is heard, and the most at once. */
  inFlight: number;
  mostInFlight: number;
  /** Runs as each order reaches the computer, before it is answered. */
  onOrder?: (channel: string) => void;
  /**
   * While set, each order heard waits here before the computer takes it, in
   * the order heard, as on a link that carries one order after another; one
   * still waiting once the computer is out of reach is lost.
   */
  gate?: Promise<void>;
  /** Each order's channel in the order the computer took it. */
  landed: string[];
};

export function computer(id: string, addresses?: () => string[]): Computer {
  const workDir = scratchDir(`infinitary-standby-${id}-`);
  return {
    id,
    workDir,
    reach: true,
    asks: [],
    orders: [],
    inFlight: 0,
    mostInFlight: 0,
    landed: [],
    keeper: new StandbyKeeper({ workDir, log: () => {}, ...(addresses ? { addresses } : {}) }),
  };
}

export function stream(
  at: Home,
  computers: Computer[],
  takeOver?: Pick<
    StandbyStreamHost,
    | "speaksTakeOver"
    | "homeFacts"
    | "nameOf"
    | "addressesChanged"
    | "walkSliceMs"
    | "step"
    | "watchApart"
  >,
) {
  const listeners = new Set<(deviceId: string) => void>();
  let views: StandbyView[] = [];
  let gone = false;
  const underWay = new Set<Promise<unknown>>();
  const stagingDir = join(scratchDir("infinitary-standby-staging-"), "standby-stream");
  const s = new StandbyStream({
    userData: at.userData,
    claudeDir: null,
    stagingDir,
    pagesDatabases: () => [
      { path: "firstmate.db", connection: () => at.db },
      { path: "knowledge/knowledge.db", connection: () => at.knowledge },
    ],
    ask: (deviceId, channel, args) => {
      const asked = (async () => {
        const there = computers.find((each) => each.id === deviceId);
        if (gone || !there?.reach) throw new DeviceOutOfReachError();
        there.asks.push(channel);
        if (there.failing) throw new Error("the computer could not answer");
        // As over the connection: the order and its answer cross as JSON.
        const order = JSON.parse(JSON.stringify(args));
        there.orders.push({ channel, args: order });
        there.inFlight += 1;
        there.mostInFlight = Math.max(there.mostInFlight, there.inFlight);
        let answer: unknown;
        try {
          there.onOrder?.(channel);
          const gate = there.gate;
          if (gate) {
            await gate;
            if (!there.reach) throw new DeviceOutOfReachError();
          }
          if (
            there.holdFirst &&
            channel !== STANDBY_HELLO_ORDER &&
            channel !== STANDBY_LACKS_ORDER
          ) {
            there.holdFirst = false;
            // Never `inFlight`: the copy writes a pack in one turn, so another order can come and go between two looks.
            while (there.mostInFlight < 2) await new Promise((resolve) => setTimeout(resolve, 5));
          }
          there.landed.push(channel);
          answer = await there.keeper.answer(channel as StandbyOrderChannel, order);
        } finally {
          there.inFlight -= 1;
        }
        if (channel === STANDBY_APPLY_ORDER && there.loseApplyAnswer) {
          there.loseApplyAnswer = false;
          throw new Error("the answer was lost on the way back");
        }
        return JSON.parse(JSON.stringify(answer));
      })();
      underWay.add(asked);
      const landed = () => underWay.delete(asked);
      asked.then(landed, landed);
      return asked;
    },
    inReach: (deviceId) => computers.find((each) => each.id === deviceId)?.reach ?? false,
    speaksCopy: (deviceId) => computers.find((each) => each.id === deviceId)?.reach ?? false,
    speaksPacks: (deviceId) => !computers.find((each) => each.id === deviceId)?.older,
    onReach: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (next) => {
      views = next;
    },
    log: (line) => process.env.STANDBY_DEBUG && console.log(line),
    // The record's thread of watches loads its own `node:fs`, which `unwatched` never reaches, so it runs only where a test asks for it.
    watchApart: false,
    ...takeOver,
  });
  opened.push({ close: () => s.dispose() });
  return {
    s,
    stagingDir,
    state: (deviceId: string) => {
      if (process.env.STANDBY_DEBUG) console.log(JSON.stringify(views));
      return views.find((view) => view.deviceId === deviceId);
    },
    reach: (there: Computer, reach: boolean) => {
      there.reach = reach;
      for (const listener of listeners) listener(there.id);
    },
    /** The home stops as one that dies does: nothing more reaches a copy once each order under way has landed. */
    stop: async () => {
      gone = true;
      s.dispose();
      await Promise.allSettled([...underWay]);
    },
  };
}

/** With no window of its own, it lasts the test's budget on the load clock. */
export const until = (check: () => boolean, what: string): Promise<void> =>
  vi.waitFor(() => expect(check(), `timed out waiting for ${what}`).toBe(true), { interval: 10 });

export const copyOf = (there: Computer) => join(there.workDir, STANDBY_DIR, STANDBY_COPY);

/** Each order of one kind as the computer heard it. */
export function ordersOf(there: Computer, channel: string): Record<string, unknown>[] {
  return there.orders
    .filter((order) => order.channel === channel)
    .map((order) => (order.args as Record<string, unknown>[])[0] as Record<string, unknown>);
}
