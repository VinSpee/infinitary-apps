import { describe, expect, it } from "vitest";
import {
  advance,
  type Judgment,
  judge,
  type Look,
  type Question,
  readsNow,
  type Watch,
} from "../scripts/android-soak.ts";

// INF-23272's approved plan (docs/android/release-steps.md, "Pass and stop"): one full day with testers, 25 phones,
// one each on Android 16 and 17, and no new crash, freeze or blocking report; in public a new crash on two people, then
// 1.09% crashes or 0.47% freezes. Missing or stale readings never pass, and a stop after release halts the build.
// INF-24857: Google's rate stops a public build only once two people are known to be affected, as the captain chose for
// build 25, and a build put back over a rate stops again for a higher one.
// INF-24258: a phone that never told its Android version or last run is missing, never a phone without a crash.
const HOUR = 3_600_000;
const START = Date.parse("2026-12-30T18:00:00Z");
const NOON = START + 25 * HOUR;

const phones = (
  used: number,
  sixteen = 1,
  seventeen = 1,
  crashed = 0,
  frozen = 0,
  toldLastRun = used,
) => ({
  at: NOON,
  value: {
    used,
    toldApi: used,
    byApi: { "36": sixteen, "37": seventeen },
    toldLastRun,
    crashed,
    frozen,
  },
});
const crash = (people: number, id = "c4f1") => ({ id, kind: "crash" as const, people });
const good: Question = {
  audience: "testers",
  since: START,
  hours: 24,
  known: [],
  now: NOON,
  readings: {
    play: { at: NOON - 20 * HOUR, value: [] },
    rates: null,
    people: null,
    phones: phones(25),
    reports: { at: NOON - HOUR / 2, value: "none" },
  },
};
const reading = (change: Partial<Question["readings"]>, more: Partial<Question> = {}): Judgment =>
  judge({ ...good, ...more, readings: { ...good.readings, ...change } });

describe("the verdict", () => {
  it("passes in the one case out of every mix of readings where each is fresh and over its bar", () => {
    const old = <T extends { at: number }>(value: T, hours: number) => ({
      ...value,
      at: NOON - hours * HOUR,
    });
    // The first of each list is the only one that may pass.
    const cases = {
      since: [START, null, NOON - 23.9 * HOUR],
      play: [
        good.readings.play,
        null,
        { at: NOON - 49 * HOUR, value: [] },
        { at: NOON + HOUR, value: [] },
        { at: NOON, value: [crash(1)] },
        { at: NOON, value: [{ ...crash(1), kind: "freeze" as const }] },
      ],
      phones: [
        phones(25),
        null,
        old(phones(40), 3),
        phones(24),
        phones(25, 0),
        phones(25, 1, 0),
        phones(30, 1, 1, 0, 0, 24),
        phones(25, 1, 1, 1),
        phones(25, 1, 1, 0, 1),
      ],
      reports: [
        good.readings.reports,
        null,
        { at: START + 23 * HOUR, value: "none" as const },
        { at: NOON, value: "blocking" as const },
      ],
    };
    const passed: string[] = [];
    let tried = 0;
    cases.since.forEach((since, a) => {
      cases.play.forEach((play, b) => {
        cases.phones.forEach((counted, c) => {
          cases.reports.forEach((reports, d) => {
            tried++;
            const { verdict } = reading({ play, phones: counted, reports }, { since });
            if (verdict === "pass") passed.push(`${a}${b}${c}${d}`);
            // The last kinds of each list are faults: they stop a build whatever else is missing.
            const fault = b >= 4 || c >= 7 || d === 3;
            expect(verdict === "stop", `${a}${b}${c}${d}`).toBe(fault);
          });
        });
      });
    });
    expect(tried).toBe(648);
    expect(passed).toEqual(["0000"]);
  });

  it("passes only with enough phones that told how their last run ended, for every count up to 30", () => {
    const released = { since: NOON - 96 * HOUR, audience: "everyone" as const };
    let tried = 0;
    for (let used = 0; used <= 30; used++) {
      for (let told = 0; told <= used; told++) {
        const counted = phones(used, 1, 1, 0, 0, told);
        const testers = reading({ phones: counted }).verdict;
        const everyone = reading({ phones: counted }, released).verdict;
        expect(testers, `testers ${used}/${told}`).toBe(told >= 25 ? "pass" : "wait");
        expect(everyone, `everyone ${used}/${told}`).toBe(told >= 1 ? "pass" : "wait");
        tried++;
      }
    }
    expect(tried).toBe(496);
  });

  it("takes six hours for a fix alone", () => {
    const since = NOON - 6.5 * HOUR;
    expect(reading({}, { since, hours: 6 }).verdict).toBe("pass");
    expect(reading({}, { since }).missing).toEqual([
      "testers have not had it for 24 hours",
      "testers' reports are not read since their time ended",
    ]);
  });

  it("stops a public build for a new crash on two people, and once Google shows rates only for a rate with two people", () => {
    const verdict = (people: number, rates: [number | null, number | null], crashed = 0) =>
      reading(
        {
          play: { at: NOON, value: [crash(people)] },
          phones: phones(60, 1, 1, crashed),
          rates: { at: NOON - 30 * HOUR, value: { crash: rates[0], freeze: rates[1] } },
        },
        { audience: "everyone" },
      ).verdict;
    expect(verdict(1, [null, null])).toBe("wait");
    expect(verdict(2, [null, null])).toBe("stop");
    expect(verdict(1, [null, null], 2)).toBe("stop");
    expect(verdict(9, [0.0108, 0.0046])).toBe("wait");
    expect(verdict(2, [0.0109, 0])).toBe("stop");
    expect(verdict(1, [0.0109, 0])).toBe("wait");
    expect(verdict(9, [0, 0.0047])).toBe("wait");
  });

  it("counts two people for a rate from any one reading that shows them, and never adds readings up", () => {
    for (const [kind, limit] of [
      ["crash", 0.0109],
      ["freeze", 0.0047],
    ] as const) {
      for (let tried = 0; tried < 3 ** 4; tried++) {
        const [mine, other, day, phone] = [1, 3, 9, 27].map((step) => Math.floor(tried / step) % 3);
        const on = (count: number) => ({ crash: 0, freeze: 0, [kind]: count });
        const { causes, look } = reading(
          {
            play: {
              at: NOON,
              value: [
                { id: "a", kind, people: mine! },
                // The rate counts a fault the last public build had too.
                { id: "b", kind, people: other!, before: true },
                { id: "c", kind: kind === "crash" ? "freeze" : "crash", people: 9 },
              ],
            },
            rates: { at: NOON, value: { crash: 0, freeze: 0, [kind]: limit } },
            people: { at: NOON, value: on(day!) },
            phones: phones(60, 1, 1, on(phone!).crash, on(phone!).freeze),
          },
          { audience: "everyone" },
        );
        const rate = kind === "crash" ? "rate:crash:1.1%" : "rate:freeze:0.5%";
        const told = `rate:${kind}`;
        const two = [mine, other, day, phone].includes(2);
        expect(causes, `${kind} ${tried}`).toEqual(two ? [rate] : []);
        expect(look.includes(told), `${kind} ${tried}`).toBe(!two);
        expect(look.includes("play:a"), `${kind} ${tried}`).toBe(mine === 2);
        expect(look).not.toContain("play:b");
      }
    }
  });

  it("stops again for a rate above the one it was put back at, and never for that one or less, for up to 30 people", () => {
    const at = (rate: number, known: string[]) =>
      reading(
        {
          rates: { at: NOON, value: { crash: rate, freeze: null } },
          people: { at: NOON, value: { crash: 2, freeze: 0 } },
        },
        { audience: "everyone", known },
      ).causes;
    const rates = new Set<number>();
    for (let used = 2; used <= 30; used++) {
      for (let hit = 1; hit <= used; hit++) rates.add(hit / used);
    }
    for (const before of rates) {
      const known = at(before, []);
      expect(known).toHaveLength(1);
      for (const rate of rates) {
        const again = at(rate, known).length > 0;
        if (rate <= before && again) throw new Error(`${rate} stopped it after ${before}`);
        // A name holds a tenth of a percent.
        if (rate >= before + 0.001 && !again) throw new Error(`${rate} passed after ${before}`);
      }
    }
    expect(rates.size).toBe(278);
    // The check that named no rate marked it known for good.
    expect(at(0.2, ["rate:crash"])).toEqual(["rate:crash:20.0%"]);
  });
});

/** A build on its way, as Google Play and its people make it: each event changes it, then the check looks. */
type World = {
  now: number;
  testers: Look["testers"];
  everyone: Look["everyone"];
  stopped: boolean;
  confirmedAt: number | null;
  people: Record<string, number>;
  unread: boolean;
  watch: Watch | null;
  /** What the captain accepted by publishing or resuming over it, from what a look had shown. */
  accepted: string[];
  shown: string[];
};

const EVENTS: Record<string, (world: World) => boolean> = {
  "testers get it": (w) => {
    if (w.testers !== "none") return false;
    w.testers = "live";
    w.confirmedAt = w.now;
    return true;
  },
  "the captain publishes": (w) => {
    if (w.testers !== "live" || w.stopped || w.everyone === "live") return false;
    w.everyone = "live";
    w.accepted = [...w.accepted, ...w.shown];
    return true;
  },
  "crash A, one more person": (w) => {
    w.people.A = (w.people.A ?? 0) + 1;
    return w.testers !== "none";
  },
  "crash B, two people": (w) => {
    if (w.people.B || w.testers === "none") return false;
    w.people.B = 2;
    return true;
  },
  "a halt lands": (w) => {
    if (w.testers !== "live" || w.stopped) return false;
    w.stopped = true;
    if (w.everyone === "live") w.everyone = "halted";
    else w.testers = "halted";
    return true;
  },
  "Play refuses a halt": (w) => {
    if (w.testers !== "live" || w.stopped) return false;
    w.stopped = true;
    return true;
  },
  "the captain resumes it": (w) => {
    if (!w.stopped) return false;
    w.stopped = false;
    w.accepted = [...w.accepted, ...w.shown];
    if (w.everyone === "halted") w.everyone = "live";
    if (w.testers === "halted") w.testers = "live";
    return true;
  },
  "readings fail or come back": (w) => {
    w.unread = !w.unread;
    return true;
  },
  "a day passes": (w) => {
    w.now += 24 * HOUR;
    return true;
  },
};

function lookAt(w: World) {
  const live = w.everyone === "live" || w.everyone === "halted";
  const value = Object.entries(w.people).map(([id, people]) => crash(people, id));
  const seen = advance(w.watch, {
    now: w.now,
    build: "20",
    version: "0.3.1",
    first: false,
    testers: w.testers,
    everyone: w.everyone,
    stopped: w.stopped,
    confirmedAt: w.confirmedAt,
    replaces: null,
    over: "18",
    fixAlone: false,
    readings: w.unread
      ? { play: null, rates: null, people: null, phones: null }
      : {
          play: { at: w.now, value },
          rates: null,
          people: null,
          phones: { ...phones(30), at: w.now },
        },
    reports: "none",
  });
  const bar = live ? 2 : 1;
  if (!w.unread && w.testers !== "none") {
    for (const [id, people] of Object.entries(w.people)) {
      if (people >= bar && !w.shown.includes(id)) w.shown = [...w.shown, id];
    }
  }
  w.watch = seen.watch;
  return seen;
}

describe("a build's watch", () => {
  it("halts a public build for every fault the captain has not accepted, in any order of seven events", () => {
    let looks = 0;
    let halts = 0;
    const walk = (world: World, order: string[]) => {
      for (const [name, happen] of Object.entries(EVENTS)) {
        const next: World = { ...world, now: world.now + HOUR, people: { ...world.people } };
        if (!happen(next)) continue;
        const { watch, wakes, halt } = lookAt(next);
        const at = [...order, name];
        looks++;
        const due =
          next.everyone === "live" &&
          !next.stopped &&
          watch.phase !== "over" &&
          next.shown.some((id) => !next.accepted.includes(id));
        if (halt !== due) throw new Error(`halt is ${halt} after ${at.join(", ")}`);
        if (halt) halts++;
        if (watch.verdict === "pass" && next.unread && watch.phase !== "over") {
          throw new Error(`passed unread after ${at.join(", ")}`);
        }
        const again = wakes.filter(
          (wake) => wake === "day-ended" && world.watch?.told.includes(wake),
        );
        if (again.length > 0) throw new Error(`woken twice after ${at.join(", ")}`);
        if (at.length < 7) walk(next, at);
      }
    };
    walk(
      {
        now: START,
        testers: "none",
        everyone: "none",
        stopped: false,
        confirmedAt: null,
        people: {},
        unread: false,
        watch: null,
        accepted: [],
        shown: [],
      },
      [],
    );
    expect(looks).toBeGreaterThan(50_000);
    expect(halts).toBeGreaterThan(1_000);
  });

  it("follows Google's rate once it shows one, and halts a build put back only when it gets worse, in any order of seven events", {
    timeout: 60_000,
  }, () => {
    type Public = {
      now: number;
      rate: number | null;
      /** Everybody hit so far; `old` is a crash the last public build had. */
      hit: { a: number; b: number; old: number };
      stopped: boolean;
      unread: boolean;
      watch: Watch | null;
      /** What must halt it and what must be told, and what the captain put it back over. */
      due: string[];
      dueRate: number;
      put: string[];
      putRate: number;
      told: string[];
    };
    const LIMIT = 0.0109;
    const rated = (rate: number) => (w: Public) => {
      if (w.rate === rate) return false;
      w.rate = rate;
      return true;
    };
    const hit = (crashed: keyof Public["hit"]) => (w: Public) => {
      w.hit[crashed]++;
      return true;
    };
    const happenings: Record<string, (w: Public) => boolean> = {
      "one more person has crash A": hit("a"),
      "someone else has crash B": hit("b"),
      "someone else has an old crash": hit("old"),
      "Google's rate is under its limit": rated(0.004),
      "Google's rate is over it": rated(0.0161),
      "Google's rate is far over it": rated(0.2),
      "a halt lands": (w) => {
        if (w.stopped) return false;
        w.stopped = true;
        return true;
      },
      "the captain puts it back": (w) => {
        if (!w.stopped) return false;
        w.stopped = false;
        w.put = [...w.put, ...w.due];
        w.putRate = Math.max(w.putRate, w.dueRate);
        w.due = [];
        w.dueRate = 0;
        return true;
      },
      "readings fail or come back": (w) => {
        w.unread = !w.unread;
        return true;
      },
    };
    let looks = 0;
    const seen = { halts: 0, again: 0, told: 0 };
    const walk = (world: Public, order: string[]) => {
      for (const [name, happen] of Object.entries(happenings)) {
        const w: Public = { ...world, now: world.now + HOUR, hit: { ...world.hit } };
        if (!happen(w)) continue;
        const at = [...order, name];
        const { a, b, old } = w.hit;
        const value = [crash(a, "a"), crash(b, "b"), { ...crash(old, "old"), before: true }];
        const { watch, wakes, halt } = advance(w.watch, {
          now: w.now,
          build: "25",
          version: "0.3.0",
          first: false,
          testers: "live",
          everyone: w.stopped ? "halted" : "live",
          stopped: w.stopped,
          confirmedAt: START - 24 * HOUR,
          replaces: null,
          over: "18",
          fixAlone: false,
          readings: w.unread
            ? { play: null, rates: null, people: null, phones: null }
            : {
                play: { at: w.now, value: value.filter(({ people }) => people > 0) },
                rates: { at: w.now, value: { crash: w.rate, freeze: null } },
                people: { at: w.now, value: { crash: a + b + old, freeze: 0 } },
                phones: { ...phones(30), at: w.now },
              },
          reports: null,
        });
        looks++;
        const says: string[] = [];
        if (!w.unread) {
          const both = Object.entries({ a, b }).flatMap(([id, people]) =>
            people >= 2 ? [id] : [],
          );
          const fresh = both.filter((id) => !w.put.includes(id));
          if (w.rate === null) w.due = [...new Set([...w.due, ...fresh])];
          else says.push(...fresh.map((id) => `look:play:${id}`));
          if (w.rate !== null && w.rate >= LIMIT && w.rate > w.putRate) {
            if (a + b + old >= 2) w.dueRate = Math.max(w.dueRate, w.rate);
            else says.push("look:rate:crash");
          }
        }
        const due = !w.stopped && (w.due.length > 0 || w.dueRate > 0);
        if (halt !== due) throw new Error(`halt is ${halt} after ${at.join(", ")}`);
        if (halt) seen.halts++;
        if (halt && w.putRate > 0 && w.dueRate > 0) seen.again++;
        if (!w.stopped) {
          w.told = [...new Set([...w.told, ...says])];
          const looked = watch.told.filter((told) => told.startsWith("look:"));
          if ([...looked].sort().join() !== [...w.told].sort().join()) {
            throw new Error(`told ${looked.join(", ")} after ${at.join(", ")}`);
          }
          const tells = wakes.includes("look") || wakes.includes("look-rate");
          if (tells !== w.told.length > world.told.length) {
            throw new Error(`woke for ${wakes.join(", ")} after ${at.join(", ")}`);
          }
          if (tells) seen.told++;
        }
        w.watch = watch;
        if (at.length < 7) walk(w, at);
      }
    };
    walk(
      {
        now: START,
        rate: null,
        hit: { a: 0, b: 0, old: 0 },
        stopped: false,
        unread: false,
        watch: null,
        due: [],
        dueRate: 0,
        put: [],
        putRate: 0,
        told: [],
      },
      [],
    );
    expect(looks).toBeGreaterThan(1_000_000);
    expect(seen.halts).toBeGreaterThan(10_000);
    expect(seen.again).toBeGreaterThan(100);
    expect(seen.told).toBeGreaterThan(1_000);
  });

  it("wakes the crew for the Publish card at the first look after 24 hours, passed or not", () => {
    const world: World = {
      now: START,
      testers: "live",
      everyone: "pending",
      stopped: false,
      confirmedAt: START,
      people: {},
      unread: true,
      watch: null,
      accepted: [],
      shown: [],
    };
    const woken: number[] = [];
    for (let hour = 0; hour <= 30; hour++) {
      world.now = START + hour * HOUR;
      if (lookAt(world).wakes.includes("day-ended")) woken.push(hour);
    }
    expect(woken).toEqual([24]);
  });

  it("reads every hour for a day after release, then in two hours of each Pacific morning", () => {
    const hours = Array.from({ length: 72 }, (_, hour) => hour);
    const read = hours.filter((hour) => readsNow("everyone", START, START + hour * HOUR));
    // START is 10:00 there, so a morning's 8:00 and 9:00 are 22 and 23 hours later.
    expect(read).toEqual([...hours.slice(0, 24), 46, 47, 70, 71]);
  });
});
