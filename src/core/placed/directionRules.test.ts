import type { DecisionAnswer } from "@shared/decisions";
import { describe, expect, it } from "vitest";
import {
  answeredByJev,
  JEV_TASK,
  JEV_TASKS_WITH_SANDBOX,
  type JevDirection,
  jevReplies,
} from "../../../tests/helpers/jevComputerReadings";
import {
  askByRules,
  type ComputerChoiceComputer,
  type ComputerChoiceInput,
  type ComputerPick,
  type DirectionReadings,
  pickByRules,
} from "./computerChoice";
import type { DirectionRule, ReadDirection } from "./directionRules";

/**
 * INF-24135 and INF-23371: Automatic follows the standing directions when Jev
 * answers, "use this one last" and "only when the Mac mini is busy" included.
 */
const macBook: ComputerChoiceComputer = {
  computerId: null,
  name: "Kun's MacBook Pro",
  here: true,
  status: "room",
  roomFor: 1,
  continued: false,
};
const macMini: ComputerChoiceComputer = {
  computerId: "mini",
  name: "Kun’s Mac mini",
  here: false,
  status: "room",
  roomFor: 3,
  continued: false,
};
const sandbox: ComputerChoiceComputer = {
  computerId: "cloud",
  name: "Cloud sandbox",
  here: false,
  cloud: true,
  status: "room",
  bestModel: true,
  continued: false,
};
const busy = { status: "busy" as const, roomFor: 0 };
const fix: ComputerChoiceInput["task"] = {
  title: "Fix the ledger footer",
  goal: "The footer total is one cent off. Fix the rounding and add a test.",
  delivers: "change",
  project: "ledger",
  priority: 2,
};

const place = (pick: ComputerPick | undefined) =>
  pick ? `${pick.mode} ${pick.computerId ?? "macbook"}` : "usual";

async function ask(
  directions: JevDirection[],
  computers: ComputerChoiceComputer[] = [macBook, macMini],
  task: Partial<ComputerChoiceInput["task"]> = {},
  facts: Record<string, string> = {},
) {
  return askByRules(
    {
      allowsUse: () => true,
      decide: async (_caller, state, questions) =>
        jevReplies(state, questions, { ...JEV_TASK, ...facts }),
    },
    "t1",
    { task: { ...fix, ...task }, directions, computers },
    new AbortController().signal,
  );
}

describe("where a task starts by Jev's reading of the directions", () => {
  // The mini has the most room, so only a direction starts the task on the MacBook.
  it.each<[JevDirection, string, string, string]>([
    // direction, both have room, the MacBook is busy, the mini is busy
    ["Use Kun’s Mac mini last.", "start macbook", "start mini", "start macbook"],
    [
      "Use the Mac mini only when the MacBook Pro is busy.",
      "start macbook",
      "start mini",
      "start macbook",
    ],
    [
      "Code goes to the Mac mini first; the MacBook Pro may help when it is full.",
      "start mini",
      "start mini",
      "start macbook",
    ],
    ["Code changes run on Kun's MacBook Pro.", "start macbook", "wait macbook", "start macbook"],
    ["Never run tasks on the Mac mini.", "start macbook", "wait macbook", "start macbook"],
    ["All ledger work runs on the Mac mini.", "start mini", "start mini", "wait mini"],
    // About other work, other tasks, or hours, which the app checks itself.
    ["Documentation runs on the Mac mini.", "usual", "usual", "usual"],
    ["Database migrations run on the Mac mini.", "usual", "usual", "usual"],
    ["Commit messages stay under 72 characters.", "usual", "usual", "usual"],
    ["Use the Mac mini only from 9 PM to 7 AM.", "usual", "usual", "usual"],
  ])("%s", async (direction, both, bookBusy, miniBusy) => {
    expect(place((await ask([direction])).pick)).toBe(both);
    expect(place((await ask([direction], [{ ...macBook, ...busy }, macMini])).pick)).toBe(bookBusy);
    expect(place((await ask([direction], [macBook, { ...macMini, ...busy }])).pick)).toBe(miniBusy);
  });

  it("keeps a computer for the priorities a direction names, calling none of them to it", async () => {
    const kept: JevDirection[] = [
      "Keep the MacBook Pro for urgent and high priority tasks (P0 and P1).",
    ];
    expect(place((await ask(kept, undefined, { priority: 2 })).pick)).toBe("start mini");
    expect(place((await ask(kept, undefined, { priority: 1 })).pick)).toBe("usual");
  });

  it("holds a task off a computer only while someone uses it, and says the answer moves with that", async () => {
    const alone: JevDirection[] = ["Leave the Mac mini alone while someone uses it."];
    const used = await ask(alone, [macBook, { ...macMini, using: true }]);
    expect(place(used.pick)).toBe("start macbook");
    expect(used.depends).toEqual({ notNow: true, someone: true });
    expect(used.direction).toBe(alone[0]);
    const free = await ask(alone, [macBook, { ...macMini, using: false }]);
    expect(place(free.pick)).toBe("usual");
    expect(free.depends).toEqual({ notNow: false, someone: true });
    expect(place((await ask(alone, [{ ...macMini, using: true }])).pick)).toBe("hold mini");
  });

  it("starts a task on the computer its own words need whatever the directions say", async () => {
    const never: JevDirection[] = ["Never run tasks on the Mac mini."];
    expect(place((await ask(never, undefined, {}, { named: "mini" })).pick)).toBe("start mini");
  });

  it("is sure only when every direction was read, so running work moves on nothing less", async () => {
    expect((await ask(["Never run tasks on the Mac mini."])).sure).toBe(true);
    // Jev left what this direction says of the Mac mini unsure: its other answers place a start.
    expect((await ask(["Use Kun’s Mac mini last."])).sure).toBeUndefined();
  });

  it("asks about each direction once for every task, and again after a failed reading", async () => {
    const readings: DirectionReadings = new Map();
    let failing = true;
    const asked: string[] = [];
    const next = () =>
      askByRules(
        {
          allowsUse: () => true,
          decide: async (caller, state, questions): Promise<Record<string, DecisionAnswer>> => {
            const direction = state.facts.standing_instruction;
            asked.push(direction ? "direction" : "task");
            // Another model answering in Jev's place would cost a chat turn for each direction.
            expect(caller.nativeOnly).toBe(true);
            if (direction && failing)
              return Object.fromEntries(
                Object.keys(questions).map((id) => [
                  id,
                  { ...answeredByJev("unsure"), outcome: "failed", reason: "network" },
                ]),
              );
            return jevReplies(state, questions);
          },
        },
        "t1",
        {
          task: fix,
          directions: ["Never run tasks on the Mac mini."],
          computers: [macBook, macMini],
        },
        new AbortController().signal,
        readings,
      );
    // A ban that could not be read starts nothing on its own word: the usual rules choose.
    expect((await next()).pick).toBeUndefined();
    expect(asked).toEqual(["task", "direction", "direction"]);
    failing = false;
    asked.length = 0;
    expect(place((await next()).pick)).toBe("start macbook");
    expect(place((await next()).pick)).toBe("start macbook");
    expect(asked).toEqual(["task", "direction", "task"]);
  });
});

/**
 * INF-24135: a cloud sandbox is one more place, "only where a direction of
 * yours says so", and the captain ships sandbox picks on whichever decision
 * model is chosen, Jev included.
 */
describe("whether a task starts in a cloud sandbox by Jev's reading", () => {
  const tasks = JEV_TASKS_WITH_SANDBOX;
  const rooms = [
    [macBook, macMini, sandbox],
    [{ ...macBook, ...busy }, macMini, sandbox],
    [macBook, { ...macMini, ...busy }, sandbox],
    [{ ...macBook, ...busy }, { ...macMini, ...busy }, sandbox],
  ];
  const picks = (directions: JevDirection[], facts: Record<string, string>) =>
    Promise.all(rooms.map(async (room) => place((await ask(directions, room, {}, facts)).pick)));

  it.each<[JevDirection, keyof typeof tasks, string[]]>([
    // both have room, the MacBook is busy, the mini is busy, both are busy
    [
      "Work that needs no Mac runs in a cloud sandbox.",
      "fix",
      ["start cloud", "start cloud", "start cloud", "start cloud"],
    ],
    [
      "Docs work runs in a cloud sandbox.",
      "docs",
      ["start cloud", "start cloud", "start cloud", "start cloud"],
    ],
    ["Docs work runs in a cloud sandbox.", "fix", ["usual", "usual", "usual", "usual"]],
    [
      "Use a cloud sandbox only when the Mac mini is busy.",
      "fix",
      ["start mini", "start mini", "start cloud", "start cloud"],
    ],
    ["Use a cloud sandbox last.", "fix", ["usual", "usual", "usual", "start cloud"]],
    ["Never use a cloud sandbox.", "fix", ["usual", "usual", "usual", "usual"]],
    ["Commit messages stay under 72 characters.", "fix", ["usual", "usual", "usual", "usual"]],
    // A log on the Mac mini and an iPhone simulator are not in a sandbox.
    [
      "Work that needs no Mac runs in a cloud sandbox.",
      "freeze",
      ["usual", "usual", "usual", "usual"],
    ],
    [
      "Work that needs no Mac runs in a cloud sandbox.",
      "screen",
      ["usual", "usual", "usual", "usual"],
    ],
  ])("%s: %s", async (direction, task, expected) => {
    expect(await picks([direction], tasks[task])).toEqual(expected);
  });

  it("keeps a task off it where one direction bans it and another sends work there", async () => {
    const both: JevDirection[] = [
      "Work that needs no Mac runs in a cloud sandbox.",
      "Never use a cloud sandbox.",
    ];
    expect(await picks(both, tasks.fix)).toEqual(["usual", "usual", "usual", "usual"]);
  });

  // The captain's card said a model's plain no rules the sandbox out.
  it.each([{ fits: "no" }, { live: "yes" }, { doing: "computer" }, { on: "elsewhere" }])(
    "takes one plain answer against it as enough: %o",
    async (no) => {
      const sent: JevDirection[] = ["Work that needs no Mac runs in a cloud sandbox."];
      expect((await picks(sent, { ...tasks.docs, ...no }))[0]).toBe("usual");
    },
  );

  it("never takes a computer named for the cloud for the sandbox", async () => {
    const cloudMac = { ...macBook, name: "Cloud Mac" };
    const banned: JevDirection[] = ["Never use a cloud sandbox."];
    expect(place((await ask(banned, [cloudMac, macMini])).pick)).toBe("usual");
  });
});

/**
 * INF-24135: "just call whatever the user's chosen decision model is", so
 * what one model read of a direction never answers for the next.
 */
it("reads each direction again once another decision model is chosen", async () => {
  const readings: DirectionReadings = new Map();
  let id = "jev";
  const next = () =>
    askByRules(
      {
        allowsUse: () => true,
        active: () => ({ native: true, id }),
        decide: async (_caller, state, questions) =>
          id === "jev" || !state.facts.standing_instruction
            ? jevReplies(state, questions)
            : Object.fromEntries(
                Object.keys(questions).map((each) => [
                  each,
                  answeredByJev(each === "about" ? "no" : "unsure"),
                ]),
              ),
      },
      "t1",
      {
        task: fix,
        directions: ["Never run tasks on the Mac mini."],
        computers: [macBook, macMini],
      },
      new AbortController().signal,
      readings,
    );
  expect(place((await next()).pick)).toBe("start macbook");
  id = "another";
  expect(place((await next()).pick)).toBe("usual");
});

/**
 * Formal verification, bounded (INF-24135): every two directions out of every
 * rule about each of three computers, every room state, and someone using the
 * first computer or not. Rules, from the person's words on "use this one
 * last", "only when the Mac mini is busy" and a computer kept off:
 * 1. a computer a direction bans takes no task while another is not banned;
 * 2. a computer used last, or only once another is busy, takes no task while
 *    a computer it comes after has room and no direction keeps that one off;
 * 3. no task starts on a computer in use that a direction leaves alone then,
 *    nor on one out of reach.
 */
it("never starts a task on a computer a direction bans, puts last or leaves alone in use, for every two directions and room", () => {
  const computers = [macBook, macMini, { ...macMini, computerId: "office", name: "Office PC" }];
  const ids = ["macbook", "mini", "office"];
  const rule = (at: number, each: Partial<DirectionRule>): DirectionRule => ({
    place: ids[at] as string,
    rule: "gets",
    overflow: false,
    first: false,
    closed: false,
    kind: "all",
    ...each,
  });
  type Said = { at: number; kind: "never" | "last" | "after" | "inuse" | "use"; after?: number };
  const all: (Said & { rule: DirectionRule })[] = ids.flatMap((_id, at) => [
    { at, kind: "never" as const, rule: rule(at, { rule: "never" }) },
    { at, kind: "inuse" as const, rule: rule(at, { rule: "inuse" }) },
    { at, kind: "use" as const, rule: rule(at, {}) },
    { at, kind: "last" as const, rule: rule(at, { overflow: true, busy: "all" }) },
    ...ids.flatMap((busyId, after) =>
      after === at
        ? []
        : [{ at, kind: "after" as const, after, rule: rule(at, { overflow: true, busy: busyId }) }],
    ),
  ]);
  const facts = Object.fromEntries(
    Object.entries(JEV_TASK).map(([id, value]) => [id, answeredByJev(value)]),
  );
  const statuses = ["room", "busy", "away"] as const;
  let cases = 0;
  for (const one of all)
    for (const two of all)
      for (let room = 0; room < 27; room += 1)
        for (const using of [false, true]) {
          cases += 1;
          const listed = computers.map((computer, at) => ({
            ...computer,
            status: statuses[Math.floor(room / 3 ** at) % 3] as (typeof statuses)[number],
            using: at === 0 && using,
          }));
          const directions: ReadDirection[] = [one, two].map((each, index) => ({
            index,
            rule: each.rule,
            covers: {},
          }));
          const { pick } = pickByRules(
            { task: fix, directions: ["one", "two"], computers: listed },
            facts,
            directions,
          );
          if (pick?.mode !== "start") continue;
          const at = listed.findIndex((each) => each.computerId === pick.computerId);
          const seen = JSON.stringify({ one, two, listed, pick });
          const said = [one, two];
          const has = (computer: number, kind: Said["kind"]) =>
            said.some((each) => each.at === computer && each.kind === kind);
          // Sending work to one computer keeps it off the others, as "run X on Y" reads.
          const sentElsewhere = (computer: number) =>
            said.some((each) => each.kind === "use" && each.at !== computer);
          const keptOff = (computer: number) =>
            has(computer, "never") ||
            (has(computer, "inuse") && listed[computer]?.using === true) ||
            (sentElsewhere(computer) && !said.some((each) => each.at === computer));
          expect(listed[at]?.status, seen).not.toBe("away");
          if (ids.some((_id, other) => !keptOff(other))) {
            expect(has(at, "never"), seen).toBe(false);
            expect(has(at, "inuse") && listed[at]?.using === true, seen).toBe(false);
          }
          if (has(at, "use") || keptOff(at)) continue;
          const free = (other: number) => listed[other]?.status === "room" && !keptOff(other);
          if (has(at, "last"))
            expect(
              ids.some((_id, other) => other !== at && free(other) && !has(other, "last")),
              seen,
            ).toBe(false);
          for (const each of said)
            if (each.at === at && each.after !== undefined)
              expect(free(each.after), seen).toBe(false);
        }
  expect(cases).toBe(17_496);
});
