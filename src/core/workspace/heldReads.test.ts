import { mkdirSync } from "node:fs";
import type * as FsPromises from "node:fs/promises";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { RepoView } from "@shared/repos";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { heldFoldersWords } from "./heldReads";
import { locateProject, renderLocated } from "./projectLocator";
import { ProjectSetups } from "./projectSetups";

/**
 * Issue #1546: on a Mac nobody sits at, macOS's privacy question about
 * ~/Documents held locate_project's synchronous read, and with it the app's
 * main thread and every paired device's connection, until someone answered.
 * The read now waits off the main thread for a limited time and the first
 * mate is told which folder macOS holds.
 *
 * The stand-in holds the one read macOS would hold - the listing or stat of
 * a protected folder - until the test lets it go; every other read is real,
 * on a scratch home.
 *
 * The limit runs on a clock only the test moves, so the time this computer's
 * own disk takes never counts as a held folder.
 */

const holds = {
  paths: new Map<string, Promise<void>>(),
  calls: [] as string[],
  /** The real reads under way. */
  reading: new Set<Promise<unknown>>(),
};

async function standIn<T>(path: string, read: () => Promise<T>): Promise<T> {
  holds.calls.push(path);
  await holds.paths.get(path);
  const reading = read();
  holds.reading.add(reading);
  return reading.finally(() => holds.reading.delete(reading));
}

vi.mock("node:fs/promises", { spy: true });

const real = await vi.importActual<typeof FsPromises>("node:fs/promises");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(readdir).mockImplementation(((path: string, ...rest: [never]) =>
    standIn(String(path), () => real.readdir(path, ...rest))) as typeof readdir);
  vi.mocked(stat).mockImplementation(((path: string, ...rest: [never]) =>
    standIn(String(path), () => real.stat(path, ...rest))) as typeof stat);
});

const LIMIT_MS = 2_000;

/** Holds every read of `path` until the returned release is called. */
function holdReadsOf(path: string): () => void {
  let open: () => void = () => undefined;
  holds.paths.set(
    path,
    new Promise<void>((settle) => {
      open = settle;
    }),
  );
  return () => {
    holds.paths.delete(path);
    open();
  };
}

/** Waits for every real read under way, and for the ones the app starts once those are in. */
async function realReadsIn(): Promise<void> {
  do {
    await Promise.allSettled(holds.reading);
    await new Promise<void>((resolve) => setImmediate(resolve));
  } while (holds.reading.size > 0);
}

/** What `asked` answers as the limit passes, and not before, with only the read of `held` left. */
async function answeredAtLimit<T>(held: string, asked: Promise<T>): Promise<T> {
  let answered = false;
  const settled = () => {
    answered = true;
  };
  asked.then(settled, settled);
  await realReadsIn();
  expect(holds.calls).toContain(held);
  vi.advanceTimersByTime(LIMIT_MS - 1);
  await realReadsIn();
  expect(answered).toBe(false);
  vi.advanceTimersByTime(1);
  return asked;
}

/**
 * The longest gap between ticks of a 20 ms timer, and from the last to the end, while `run`
 * runs: the main thread's longest hold, in real time, which a read off that thread never adds to.
 */
async function longestHold<T>(run: () => Promise<T>): Promise<{ value: T; gapMs: number }> {
  let last = Date.now();
  let gapMs = 0;
  const tick = () => {
    const now = Date.now();
    gapMs = Math.max(gapMs, now - last);
    last = now;
  };
  const beat = setInterval(tick, 20);
  try {
    const value = await run();
    tick();
    return { value, gapMs };
  } finally {
    clearInterval(beat);
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(readdir).mockRestore();
  vi.mocked(stat).mockRestore();
  holds.paths.clear();
  holds.calls.length = 0;
  holds.reading.clear();
});

describe("locate_project while macOS holds ~/Documents", () => {
  const homeWithDocuments = () => {
    const home = scratchDir("infinitary-held-locate-");
    mkdirSync(join(home, "projects", "meter-scan"), { recursive: true });
    mkdirSync(join(home, "Documents", "meter-scan-notes"), { recursive: true });
    return { home, documents: join(home, "Documents") };
  };

  it("answers at the limit with the folders it could read, naming the held one", async () => {
    const { home, documents } = homeWithDocuments();
    const release = holdReadsOf(documents);
    try {
      const { value: located, gapMs } = await longestHold(() =>
        answeredAtLimit(
          documents,
          locateProject("meter-scan", { home, managed: [], limitMs: LIMIT_MS }),
        ),
      );
      expect(gapMs).toBeLessThan(LIMIT_MS);
      expect(located).toEqual({
        found: [{ path: join(home, "projects", "meter-scan"), isGitRepo: false }],
        held: [documents],
      });
      expect(renderLocated("meter-scan", located, LIMIT_MS)).toContain(
        `Reading ${documents} did not finish within`,
      );
    } finally {
      release();
    }
  });

  it("joins the read still held instead of starting another, and reads the folder once answered", async () => {
    const { home, documents } = homeWithDocuments();
    const release = holdReadsOf(documents);
    const locate = () => locateProject("meter-scan", { home, managed: [], limitMs: LIMIT_MS });
    for (let ask = 0; ask < 2; ask += 1) {
      const asked = locate();
      vi.advanceTimersByTime(LIMIT_MS);
      expect((await asked).held).toContain(documents);
    }
    expect(holds.calls.filter((path) => path === documents)).toHaveLength(1);

    release();
    const answered = await locate();
    expect(answered.held).toEqual([]);
    expect(answered.found.map((one) => one.path)).toEqual([
      join(home, "projects", "meter-scan"),
      join(documents, "meter-scan-notes"),
    ]);
  });

  it("tells the first mate on a Mac that macOS is asking on that Mac's own screen", () => {
    expect(heldFoldersWords(["/Users/sam/Documents"], 4_000, "darwin")).toBe(
      "Reading /Users/sam/Documents did not finish within 4 seconds. macOS is most likely asking on this Mac's own screen whether Infinitary may open it, and the read waits until someone answers there. Someone at this Mac, or on Screen Sharing to it, can answer; giving Infinitary Full Disk Access in System Settings, Privacy & Security answers it for every folder. Ask again once it is answered.",
    );
  });
});

describe("project setup's folder check while macOS holds the folder", () => {
  it("refuses at the limit naming the held folder, with no card", async () => {
    const home = scratchDir("infinitary-held-setup-");
    const folder = join(home, "Documents", "meter");
    mkdirSync(folder, { recursive: true });
    const cards: string[] = [];
    const checked: unknown[] = [];
    const setups = new ProjectSetups({
      repos: {
        check: async (spec) => {
          checked.push(spec);
          return { name: "meter", origin: null, host: null, startsGit: false };
        },
        batchesOffered: () => false,
        list: () => [] as RepoView[],
      },
      devices: () => [],
      raiseCard: (card) => cards.push(card.id),
      tell: () => undefined,
      broadcast: () => undefined,
      home,
      folderReadLimitMs: LIMIT_MS,
    });
    const release = holdReadsOf(folder);
    try {
      const { value: refusal, gapMs } = await longestHold(() =>
        answeredAtLimit(
          folder,
          setups.propose({ kind: "adopt", path: folder }).then(
            () => "",
            (error: Error) => error.message,
          ),
        ),
      );
      expect(gapMs).toBeLessThan(LIMIT_MS);
      expect(refusal).toContain(`Reading ${folder} did not finish within`);
      expect(refusal).not.toContain("No folder exists");
      expect(checked).toEqual([]);
      expect(cards).toEqual([]);
    } finally {
      release();
    }
  });
});
