import { EventEmitter } from "node:events";
import { join } from "node:path";
import type { HostBrowserOpen, HostBrowserPage, HostPageEvents } from "@core/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { createChromeEngine } from "./chromeEngine";
import { createFrontWatch } from "./chromeFront";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));

/**
 * The task browser's windows and the Dock on a Mac, with a stand-in for
 * Chrome and macOS. How the stand-in's windows move is what macOS 26.6.2 and
 * Chrome 159 did in a virtual Mac (INF-19318, INF-19326): with Stage Manager
 * on, a window made minimized stays in the Dock, one that came out answers
 * ok to a minimize and stays out, and it goes back only while its app is
 * hidden. A Dock click brings out one minimized window and shows the app.
 * Which app is in front is what the same two did there too: Chrome takes the
 * front about 50 ms after a page opens a window of its own and about 550 ms
 * after it opens one in its opener's window, once Chrome was in front before
 * or while nobody types, and keeps it until someone else takes it.
 */

type Message = { id: number; method: string; params?: Record<string, unknown> };
type Step =
  | "click"
  | "second page"
  | "own window"
  | "refused page"
  | "passkey"
  | "leave question"
  | "stage";

const STEPS: readonly Step[] = [
  "click",
  "second page",
  "own window",
  "refused page",
  "passkey",
  "leave question",
  "stage",
];
/** The apps on the stand-in's screen, by their processes. */
const PERSONS = 501;
const TASKS = 4093;
const OWN = 777;
/** Longer than a Dock click's own 3 s, and than a window's way back to the Dock. */
const STEP_MS = 6_000;

const running = new Map<string, Mac>();

class Mac {
  handed = 0;
  hides = 0;
  /** The app in front, by its process. */
  front = PERSONS;
  private readonly fronts = new EventEmitter();
  private appHidden = false;
  private readonly windows: ("minimized" | "normal" | "closed")[] = [];
  private readonly out = new EventEmitter();
  private pages: HostBrowserPage[] = [];
  readonly engine;

  constructor(
    dir: string,
    private stage: boolean,
    private readonly canHide: boolean,
  ) {
    running.set(dir, this);
    this.engine = createChromeEngine({
      executable: () => dir,
      platform: "darwin",
      profileDir: join(dir, "profile"),
      downloadsDir: join(dir, "downloads"),
      env: () => ({}),
      clipboard: {
        readText: () => "",
        keep: () => undefined,
        clear: () => undefined,
        empty: () => true,
        read: () => ({ text: "", html: "", png: "" }),
        write: () => undefined,
      },
      log: () => undefined,
      ownBrowser: () => {
        this.handed += 1;
        this.toFront(OWN);
      },
      hideApp: async () => {
        this.hides += 1;
        if (!this.canHide) throw new Error("no such process");
        this.appHidden = true;
      },
      watchFront: createFrontWatch({
        pid: () => this.front,
        bring: (pid) => this.toFront(pid),
        onChange: (heard) => {
          this.fronts.on("change", heard);
          return () => this.fronts.off("change", heard);
        },
      }),
    });
  }

  /** An app comes to the front: by a click, or by itself. */
  toFront(pid: number): void {
    if (this.front === pid) return;
    this.front = pid;
    this.fronts.emit("change");
  }

  process(): unknown {
    const input = Object.assign(new EventEmitter(), {
      write: (text: string) => {
        const message = JSON.parse(text.slice(0, -1)) as Message;
        queueMicrotask(() => this.answer(message));
        return true;
      },
    });
    return Object.assign(new EventEmitter(), {
      pid: TASKS,
      exitCode: 0,
      signalCode: null,
      stdio: [null, null, null, input, this.out],
      kill: () => true,
    });
  }

  private send(message: object): void {
    this.out.emit("data", Buffer.from(`${JSON.stringify(message)}\0`));
  }

  private answer({ id, method, params = {} }: Message): void {
    const at = Number(params.windowId);
    const asked = (params.bounds as { windowState?: string } | undefined)?.windowState;
    let result: object = {};
    if (method === "Browser.getVersion") result = { product: "Chrome/159.0.8154.113" };
    if (method === "Target.createBrowserContext") result = { browserContextId: "context" };
    if (method === "Browser.getWindowForTarget") {
      result = { windowId: Number(String(params.targetId).split("-")[0]) };
    }
    if (this.windows[at] === "closed") {
      this.send({ id, error: { code: -32000, message: "Browser window not found" } });
      return;
    }
    if (method === "Browser.getWindowBounds")
      result = { bounds: { windowState: this.windows[at] } };
    if (method === "Browser.setWindowBounds" && asked === "normal") {
      this.bringOut(at);
      this.toFront(TASKS);
    }
    if (method === "Browser.setWindowBounds" && asked === "minimized") {
      if (!this.stage || this.appHidden) this.windows[at] = "minimized";
    }
    if (method === "Target.createTarget") {
      const targetId = `${this.windows.push("minimized") - 1}-first`;
      this.attach(targetId);
      result = { targetId };
    }
    this.send({ id, result });
  }

  private attach(
    targetId: string,
    opened: { type?: string; openerId?: string; url?: string } = {},
  ): void {
    const targetInfo = {
      targetId,
      type: "page",
      browserContextId: "context",
      url: "about:blank",
      ...opened,
    };
    this.send({
      method: "Target.attachedToTarget",
      params: { sessionId: `session-${targetId}`, targetInfo, waitingForDebugger: true },
    });
  }

  private bringOut(at: number): void {
    this.windows[at] = "normal";
    this.appHidden = false;
  }

  async open(): Promise<void> {
    this.pages.push(await this.engine.open(browserOpen()));
  }

  click(): void {
    const at = this.windows.indexOf("minimized");
    if (at >= 0) this.bringOut(at);
    this.appHidden = false;
    this.toFront(TASKS);
  }

  /** A site's service or shared worker starts, which has no window. */
  worker(type: string): void {
    this.attach("0-worker", { type, url: "https://site.example/worker.js" });
  }

  /** A page opens another, which Chrome shows in the window its opener is in. */
  secondPage(url = "about:blank"): void {
    this.bringOut(0);
    this.attach(`0-second-${Date.now()}`, { openerId: "0-first", url });
    setTimeout(() => this.toFront(TASKS), 550);
  }

  /**
   * A page opens another in a window of its own, as one opened with a size
   * gets; `heardAfter`, a busy app reads of the page only that long after it
   * reads that Chrome is in front.
   */
  ownWindow(heardAfter?: number): void {
    const at = this.windows.push("normal") - 1;
    this.appHidden = false;
    const attach = () => this.attach(`${at}-own`, { openerId: "0-first" });
    if (heardAfter === undefined) attach();
    else setTimeout(attach, 50 + heardAfter);
    setTimeout(() => this.toFront(TASKS), 50);
  }

  /**
   * Chrome draws a page's own leave question: it tells of the dialog, then
   * brings the page's window out (outside issue #1925).
   */
  leaveQuestion(): void {
    this.dialog("beforeunload");
    setTimeout(() => {
      this.bringOut(0);
      this.toFront(TASKS);
    }, 100);
  }

  dialog(type: string): void {
    this.send({
      method: "Page.javascriptDialogOpening",
      sessionId: "session-0-first",
      params: { type, message: "", url: "https://asks.example/" },
    });
  }

  passkey(at: number, shown: boolean): void {
    void this.pages[at]?.showWindow?.(shown);
  }

  close(at: number): void {
    this.pages[at]?.close();
    this.windows[at] = "closed";
  }

  do(step: Step): void {
    if (step === "click") this.click();
    if (step === "second page") this.secondPage();
    if (step === "own window") this.ownWindow();
    if (step === "refused page") this.secondPage("https://refused.example/");
    if (step === "passkey") {
      this.passkey(0, true);
      setTimeout(() => this.passkey(0, false), 1_000);
    }
    if (step === "leave question") this.leaveQuestion();
    if (step === "stage") this.stage = !this.stage;
  }

  inDock(): boolean {
    return this.windows.every((state) => state !== "normal");
  }
}

function browserOpen(): HostBrowserOpen {
  const events: HostPageEvents = {
    onNavigated: () => undefined,
    onLoadFailed: () => undefined,
    onDialog: async () => ({ accept: false }),
    onFileChooser: () => undefined,
    onPicker: () => undefined,
    onPopup: (url) =>
      url === "about:blank"
        ? { events, viewport: { width: 800, height: 600 }, opened: () => undefined }
        : undefined,
    onPageError: () => undefined,
    onConsole: () => undefined,
    onNetwork: () => undefined,
    onGone: () => undefined,
    onClosed: () => undefined,
    onAsk: async () => false,
  };
  return {
    ...events,
    viewport: { width: 800, height: 600 },
    proxy: { host: "127.0.0.1", port: 9, username: "user", password: "password" },
    allow: () => true,
    onRefused: () => undefined,
    onDownload: () => undefined,
  };
}

const LOOK_MS = 100;
/** The clock moves for every stand-in at once; each slice's answers arrive before the next. */
async function pass(ms: number): Promise<void> {
  for (let gone = 0; gone < ms; gone += LOOK_MS) {
    vi.advanceTimersByTime(LOOK_MS);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function macs(settings: { stage: boolean; canHide: boolean }[]): Promise<Mac[]> {
  const dir = scratchDir("chrome-dock-");
  const made = settings.map(
    ({ stage, canHide }, at) => new Mac(join(dir, String(at)), stage, canHide),
  );
  await Promise.all(made.map((mac) => mac.open()));
  await pass(STEP_MS);
  return made;
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  spawn.mockImplementation((dir: string) => running.get(dir)?.process());
});

afterEach(async () => {
  await Promise.all([...running.values()].map((mac) => mac.engine.stop()));
  running.clear();
  vi.useRealTimers();
  spawn.mockReset();
});

// Outside request #1554: with Stage Manager on, the person's own Chrome opened
// a blank window and took focus every 3 s, with nobody clicking the Dock.
describe("a task window Stage Manager keeps out of the Dock", () => {
  it.each([
    ["nothing when a page opens a second page", "second page", 0],
    ["nothing when a page's second page is refused", "refused page", 0],
    ["nothing when a passkey's window was shown and put back", "passkey", 0],
    ["one Dock click once", "click", 1],
  ] as const)("hands the person's own browser %s", async (_what, step, times) => {
    const [mac] = await macs([{ stage: true, canHide: false }]);
    mac?.do(step);
    await pass(12_000);
    expect(mac?.inDock()).toBe(false);
    expect(mac?.handed).toBe(times);
  });

  it("stays out while the captain has another task's window for a passkey, and goes back after", async () => {
    const [mac] = await macs([{ stage: true, canHide: true }]);
    await mac?.open();
    await pass(STEP_MS);
    mac?.passkey(1, true);
    mac?.do("second page");
    await pass(STEP_MS);
    expect(mac?.hides).toBe(0);
    mac?.passkey(1, false);
    await pass(STEP_MS);
    expect(mac?.inDock()).toBe(true);
    expect(mac?.handed).toBe(0);
  });

  it("goes back once the passkey's own browser closed with its window out", async () => {
    const [mac] = await macs([{ stage: true, canHide: true }]);
    await mac?.open();
    await pass(STEP_MS);
    mac?.passkey(1, true);
    mac?.do("second page");
    await pass(STEP_MS);
    mac?.close(1);
    await pass(STEP_MS);
    expect(mac?.inDock()).toBe(true);
    expect(mac?.handed).toBe(0);
  });
});

// Outside request #1044: a Dock click meant for the person's own Chrome opens
// it, one just after a task opened its page too.
it.each([
  { stage: true, after: 100 },
  { stage: true, after: 1_000 },
  { stage: false, after: 100 },
  { stage: false, after: 1_000 },
])(
  "hands over once for a Dock click $after ms after a page opened, with Stage Manager on: $stage",
  async ({ stage, after }) => {
    const mac = new Mac(join(scratchDir("chrome-dock-"), "0"), stage, true);
    await mac.open();
    await pass(after);
    mac.do("click");
    await pass(STEP_MS);
    expect(mac.handed).toBe(1);
    expect(mac.inDock()).toBe(true);
    expect(mac.front).toBe(OWN);
  },
);

it("gives the front back when it reads that Chrome took it before it hears of the page", async () => {
  const [mac] = await macs([{ stage: false, canHide: true }]);
  mac?.ownWindow(100);
  await pass(STEP_MS);
  expect(mac?.front).toBe(PERSONS);
});

// A window a page opens never holds the front, but one the captain asked for
// does, even while another page opens.
it.each([0, 100, 700, 1_400])(
  "leaves a passkey's window in front %i ms after a page opened a window of its own",
  async (after) => {
    const [mac] = await macs([{ stage: false, canHide: true }]);
    mac?.do("own window");
    await pass(after);
    mac?.passkey(0, true);
    await pass(STEP_MS);
    expect(mac?.front).toBe(TASKS);
  },
);

// A worker has no window, so its start takes nothing.
it.each(["service_worker", "shared_worker"])(
  "leaves the person at a passkey's window they come back to just after a %s started",
  async (type) => {
    const [mac] = await macs([{ stage: false, canHide: true }]);
    mac?.passkey(0, true);
    await pass(STEP_MS);
    mac?.toFront(PERSONS);
    mac?.worker(type);
    await pass(100);
    mac?.toFront(TASKS);
    await pass(STEP_MS);
    expect(mac?.front).toBe(TASKS);
  },
);

// Outside issue #1925: a page's leave question opened the person's own Chrome,
// which took what they typed. One just after a page opened is no click either,
// and its window goes back as soon, not once the page's opening is over.
it.each([100, 1_000, 1_400])(
  "puts the window back within a second and hands nothing over for a leave question %i ms after a page opened",
  async (after) => {
    const mac = new Mac(join(scratchDir("chrome-dock-"), "0"), false, true);
    await mac.open();
    await pass(after);
    mac.do("leave question");
    await pass(1_000);
    expect(mac.inDock()).toBe(true);
    await pass(STEP_MS);
    expect(mac.handed).toBe(0);
    expect(mac.inDock()).toBe(true);
  },
);

// Chrome brings no window out for these, so the click is the person's (outside
// issue #1925 leaves a Dock click as it was).
it.each(["alert", "confirm", "prompt"])(
  "hands over once for a Dock click just after a page's %s",
  async (type) => {
    const mac = new Mac(join(scratchDir("chrome-dock-"), "0"), false, true);
    await mac.open();
    await pass(STEP_MS);
    mac.dialog(type);
    await pass(100);
    mac.do("click");
    await pass(STEP_MS);
    expect(mac.handed).toBe(1);
    expect(mac.inDock()).toBe(true);
  },
);

// The rules (docs/task-browser.md, "The person's own browser on a Mac"): each
// Dock click opens the person's own browser once, and nothing else opens it;
// and only a Dock click or a passkey's window takes the front from the app the
// person has there.
describe("in every order of three steps", () => {
  const settings = [
    { stage: true, canHide: true },
    { stage: true, canHide: false },
    { stage: false, canHide: true },
    { stage: false, canHide: false },
  ];

  it.each(settings.flatMap((setting) => STEPS.map((first) => ({ ...setting, first }))))(
    "hands over and leaves the front for each Dock click and never for a page, starting with Stage Manager on: $stage, Chrome hides: $canHide, then $first",
    async ({ stage, canHide, first }) => {
      const orders = STEPS.flatMap((b) => STEPS.map((c) => [first, b, c]));
      expect(orders).toHaveLength(49);
      const made = await macs(orders.map(() => ({ stage, canHide })));
      // `docked`: each window, and whether it is in the Dock.
      const expected = orders.map(() => ({ stage, docked: [true], handed: 0 }));
      const wrong: string[] = [];
      for (let at = 0; at < 3; at += 1) {
        const fronts = orders.map((order, index) => {
          const step = order[at] as Step;
          const mac = made[index] as Mac;
          const due = expected[index] as (typeof expected)[number];
          if (step === "stage") due.stage = !due.stage;
          // The window the step brings out. One that is out already has nothing a click could bring out.
          const out =
            step === "stage"
              ? -1
              : step === "own window"
                ? due.docked.push(true) - 1
                : step === "click"
                  ? due.docked.indexOf(true)
                  : 0;
          due.docked = due.docked.map(
            (docked, each) => !due.stage || canHide || (docked && each !== out),
          );
          const opens = step === "click" && out >= 0;
          if (opens) due.handed += 1;
          // The person is at their own app each time.
          mac.toFront(PERSONS);
          mac.do(step);
          if (opens) return OWN;
          return step === "click" || step === "passkey" ? TASKS : PERSONS;
        });
        await pass(STEP_MS);
        for (const [index, mac] of made.entries()) {
          const due = expected[index];
          const inDock = due?.docked.every(Boolean);
          const front = fronts[index];
          if (mac.handed === due?.handed && mac.inDock() === inDock && mac.front === front)
            continue;
          wrong.push(
            `${orders[index]?.slice(0, at + 1)}: ${mac.handed} for ${due?.handed}, in the Dock ${mac.inDock()}, in front ${mac.front} for ${front}`,
          );
        }
      }
      expect(wrong).toEqual([]);
    },
  );
});
