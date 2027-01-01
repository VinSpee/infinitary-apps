import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GIVEN_BACK_MS,
  keepOverlayKeys,
  LOOK_MS,
  type OverlayKeys,
  TOLD_LATE_MS,
} from "./overlayKeys";

// Intent: the captain's choice on this change's review, for a page's window
// that opens while a person types in the card overlay: "Keep the overlay up
// and take the keys back." It still goes as the person leaves it
// (docs/card-overlay.md, "Going back").

// Each another process than this one, which stands for the app itself.
const EDITOR = process.pid + 1;
const NOTES = process.pid + 2;
const OWN = process.pid + 3;
/** The browser a task's pages run in, a program of its own. */
const TASKS = process.pid + 4;
const PROGRAMS: Record<number, string> = {
  [EDITOR]: "TextEdit",
  [NOTES]: "Notes",
  [OWN]: "Microsoft Edge",
  [TASKS]: "Google Chrome",
};

/** What happens on the Mac: a page opens and the front is given back, or the person does something. */
type World = "taken" | "given back" | "click card" | "click under" | "notes" | "own browser";
/** What the overlay hears: the app in front, or the keys it lost. Each comes in order, but not the two together. */
type Told = "told front" | "told keys";

/**
 * What the front reads as when macOS tells of an app there: that app, the one
 * that came after it meanwhile, or still the one before it.
 */
const READINGS = ["told", "ahead", "behind"] as const;
type Reading = (typeof READINGS)[number];

/** A stand-in for macOS with the overlay up over the person's editor. */
class Mac {
  up = true;
  hasKeys = true;
  private front = EDITOR;
  private read = EDITOR;
  private persons = EDITOR;
  private fronts: number[] = [];
  private lost = 0;
  readonly listeners = new Set<() => void>();
  readonly keys: OverlayKeys;

  constructor(private readonly reading: Reading) {
    this.keys = keepOverlayKeys(
      {
        pid: () => (reading === "ahead" ? this.front : this.read),
        program: (pid) => PROGRAMS[pid],
        onChange: (heard) => {
          this.listeners.add(heard);
          return () => this.listeners.delete(heard);
        },
      },
      {
        takeKeys: () => {
          this.hasKeys = true;
        },
        leave: () => {
          this.up = false;
          this.hasKeys = false;
          this.keys.stop();
        },
      },
    );
  }

  private bring(pid: number): void {
    if (this.front !== pid) this.fronts.push(pid);
    this.front = pid;
    if (pid !== TASKS) this.persons = pid;
  }

  /** An app that comes to the front takes the keys, and so does one clicked there. */
  private take(pid: number): void {
    this.bring(pid);
    if (this.hasKeys) this.lost += 1;
    this.hasKeys = false;
  }

  can(what: World | Told): boolean {
    if (what === "told front") return this.fronts.length > 0;
    return what !== "told keys" || this.lost > 0;
  }

  do(what: World | Told): void {
    if (what === "taken") this.take(TASKS);
    if (what === "given back") this.take(this.persons);
    // It can make this program the active one, and the panel keeps the keys.
    if (what === "click card") this.bring(process.pid);
    if (what === "click under") this.take(this.front);
    if (what === "notes") this.take(NOTES);
    if (what === "own browser") this.take(OWN);
    if (what === "told front") {
      const now = this.fronts.shift() ?? this.read;
      if (this.reading !== "behind") this.read = now;
      for (const heard of [...this.listeners]) heard();
      this.read = now;
    }
    if (what === "told keys") {
      this.lost -= 1;
      if (this.up) this.keys.lost();
    }
  }
}

/** How long macOS takes to tell each thing, in ms. */
const TAKES = [0, 60];

type Order = { reading: Reading; takes: number; clicked: boolean; steps: (World | Told)[] };

const isTold = (step: World | Told): step is Told => step === "told front" || step === "told keys";

function played({ reading, takes, clicked, steps }: Order): Mac {
  const mac = new Mac(reading);
  if (clicked) {
    mac.do("click card");
    mac.do("told front");
    vi.advanceTimersByTime(GIVEN_BACK_MS);
  }
  for (const step of steps) {
    if (isTold(step)) vi.advanceTimersByTime(takes);
    mac.do(step);
  }
  return mac;
}

/** Every order in which `world` happens and is told, for each way the front reads, at once or late, the card clicked before or not. */
function orders(world: World[]): Order[] {
  const grow = (order: Order, next: number): Order[] => {
    const mac = played(order);
    vi.clearAllTimers();
    const on = (step: World | Told, then: number) =>
      grow({ ...order, steps: [...order.steps, step] }, then);
    const happens = world[next];
    const ways = [
      ...(happens ? on(happens, next + 1) : []),
      ...(["told front", "told keys"] as const).flatMap((told) =>
        mac.can(told) ? on(told, next) : [],
      ),
    ];
    return ways.length > 0 ? ways : [order];
  };
  return READINGS.flatMap((reading) =>
    TAKES.flatMap((takes) =>
      [false, true].flatMap((clicked) => grow({ reading, takes, clicked, steps: [] }, 0)),
    ),
  );
}

const TWO_PAGES: World[] = ["taken", "given back", "taken", "given back"];

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the card overlay, in every order macOS can tell it what happened", () => {
  it("has the keys again within a look once two pages opened, and goes at a click under it", () => {
    const wrong = orders(TWO_PAGES).find((order) => {
      const mac = played(order);
      vi.advanceTimersByTime(LOOK_MS);
      const back = mac.up && mac.hasKeys;
      vi.advanceTimersByTime(GIVEN_BACK_MS);
      const stayed = mac.up && mac.hasKeys;
      mac.do("click under");
      mac.do("told keys");
      vi.advanceTimersByTime(TOLD_LATE_MS);
      return !back || !stayed || mac.up;
    });
    expect(wrong).toBeUndefined();
  });

  it.each(["notes", "own browser"] as const)(
    "goes once the person went to their %s, before, between or after two pages open",
    (place) => {
      const worlds = [0, 1, 2, 3, 4].map((at): World[] => [...TWO_PAGES.slice(0, at), place]);
      const wrong = worlds.flatMap(orders).find((order) => {
        const mac = played(order);
        vi.advanceTimersByTime(GIVEN_BACK_MS);
        return mac.up;
      });
      expect(wrong).toBeUndefined();
    },
  );
});

it("hears nothing more of the app in front once it is gone", () => {
  const mac = new Mac("told");
  mac.keys.stop();
  expect(mac.listeners.size).toBe(0);
});
