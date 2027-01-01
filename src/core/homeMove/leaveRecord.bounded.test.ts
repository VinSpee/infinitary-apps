import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { finishRecordAside, putRecordAside } from "./leaveRecord";
import { HOME_MOVING, RECORD_LEAVING, RECORD_ROOTS, WAY_BACK_KEY } from "./record";

/**
 * What the system refuses to move, as Windows refuses a file a program has
 * open and every folder over it; a test sets it. The real one is
 * `leaveRecord.windows.integration.test.ts`'s.
 */
const system = vi.hoisted(() => ({ refuses: (_from: string): string | null => null }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const renameSync: typeof real.renameSync = (from, to) => {
    const code = system.refuses(String(from));
    if (code)
      throw Object.assign(new Error(`${code}: resource busy or locked, rename '${from}'`), {
        code,
        syscall: "rename",
        path: String(from),
        dest: String(to),
      });
    real.renameSync(from, to);
  };
  return { ...real, renameSync, default: { ...real, renameSync } };
});

afterEach(() => {
  system.refuses = () => null;
});

/**
 * INF-24173, from outside issue 2774's fifth part: after a move the old
 * computer's record "is closed before it is set aside, the step is tried
 * again, and the person is told if it still fails" (docs/devices.md, "The
 * computer it leaves").
 */

const MOVE = "7c0f4b52-3f0e-4e0f-9d53-1f8f5a4f2f10";
const FOLDERS = ["knowledge", "crewmates", "integrations", "plugins", "hooks", "firstmate"];
/** The files a used record keeps, one for each root, its database's sidecars and the move's own folder. */
const FILES = [
  ...RECORD_ROOTS.map((root) => (FOLDERS.includes(root) ? `${root}/one/kept.txt` : root)),
  "firstmate.db-wal",
  "firstmate.db-shm",
  `${HOME_MOVING}/pending.json`,
  WAY_BACK_KEY,
];

function put(dir: string, files: readonly string[], says: string): void {
  for (const file of files) {
    const at = join(dir, ...file.split("/"));
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, `${says}: ${file}`);
  }
}

/** Every file under `dir` and its text, by its path there. */
function filesOf(dir: string, under = dir): Record<string, string> {
  if (!existsSync(under)) return {};
  return Object.assign(
    {},
    ...readdirSync(under, { withFileTypes: true }).map((entry) => {
      const at = join(under, entry.name);
      return entry.isDirectory()
        ? filesOf(dir, at)
        : { [relative(dir, at).split(sep).join("/")]: readFileSync(at, "utf8") };
    }),
  );
}

function left() {
  const userData = scratchDir("infinitary-leave-record-");
  put(userData, FILES, "the old record");
  put(userData, ["work/joined.json", "window.json"], "this computer's own");
  return { userData, work: join(userData, "work"), before: filesOf(userData) };
}

/** Every byte of the record is under this move's folder, and what is this computer's own stands. */
function expectAside(at: ReturnType<typeof left>, label: string): void {
  const now = filesOf(at.userData);
  const mark = `moved-away/${MOVE}/${RECORD_LEAVING}`;
  const { [mark]: marked, ...rest } = now;
  expect(marked, label).toBeDefined();
  const expected = Object.fromEntries(
    Object.entries(at.before).map(([path, text]) => [
      text.startsWith("the old record") ? `moved-away/${MOVE}/${path}` : path,
      text,
    ]),
  );
  expect(rest, label).toEqual(expected);
}

const quiet = { log: () => {}, tries: { everyMs: 1, limitMs: 0 } };
const holding = (userData: string, file: string) => (from: string) => {
  const held = join(userData, ...file.split("/"));
  return held === from || held.startsWith(`${from}${sep}`) ? "EBUSY" : null;
};

it("sets the whole record aside at the next look once whatever held a file of it lets go, for each file held", async () => {
  for (const file of FILES) {
    const at = left();
    system.refuses = holding(at.userData, file);
    const refused = await putRecordAside(at.userData, MOVE, quiet);
    // The answer is the held file, or the record's own folder over it.
    const held = join(at.userData, ...file.split("/"));
    expect(refused && (held === refused || held.startsWith(`${refused}${sep}`)), file).toBe(true);
    expect(existsSync(held), file).toBe(true);
    // Still held: a second look leaves it and says so again.
    expect(
      finishRecordAside(at.userData, at.work, () => {}),
      file,
    ).toBe(refused);
    system.refuses = () => null;
    expect(
      finishRecordAside(at.userData, at.work, () => {}),
      file,
    ).toBeNull();
    expectAside(at, file);
  }
});

it("finishes the whole record at the next start wherever the first try was cut off", async () => {
  // One folder is moved whole, so the last cut is the one that never comes.
  for (let cut = 0; ; cut++) {
    const at = left();
    let moves = 0;
    system.refuses = (from) => {
      if (from.endsWith(".tmp")) return null;
      return moves++ >= cut ? "ENOSPC" : null;
    };
    const refused = await putRecordAside(at.userData, MOVE, quiet);
    system.refuses = () => null;
    expect(
      finishRecordAside(at.userData, at.work, () => {}),
      `cut ${cut}`,
    ).toBeNull();
    expectAside(at, `cut ${cut}`);
    if (refused === null) {
      expect(cut).toBeGreaterThan(RECORD_ROOTS.length);
      return;
    }
  }
});

it("closes the record before each try, and is done as soon as the hold ends", async () => {
  const at = left();
  let open = true;
  let closes = 0;
  const busy = holding(at.userData, "firstmate.db");
  system.refuses = (from) => (open ? busy(from) : null);
  const refused = await putRecordAside(at.userData, MOVE, {
    log: () => {},
    tries: { everyMs: 1, limitMs: 60_000 },
    // The third close is the one that lets go.
    close: () => {
      if (++closes === 3) open = false;
    },
  });
  expect(refused).toBeNull();
  expect(closes).toBe(3);
  expectAside(at, "closed at the third try");
});

it("keeps a file made again where one already went aside beside it, and deletes neither", async () => {
  const at = left();
  system.refuses = holding(at.userData, WAY_BACK_KEY);
  await putRecordAside(at.userData, MOVE, quiet);
  system.refuses = () => null;
  put(at.userData, ["firstmate.db", "knowledge/late.md"], "written late");
  expect(finishRecordAside(at.userData, at.work, () => {})).toBeNull();
  const aside = filesOf(join(at.userData, "moved-away", MOVE));
  expect(aside["firstmate.db"]).toBe("the old record: firstmate.db");
  expect(aside["knowledge/one/kept.txt"]).toBe("the old record: knowledge/one/kept.txt");
  expect(aside["made-since/firstmate.db"]).toBe("written late: firstmate.db");
  expect(aside["made-since/knowledge/late.md"]).toBe("written late: knowledge/late.md");
  expect(existsSync(join(at.userData, "firstmate.db"))).toBe(false);
});

it("leaves alone a record no move left, and any while a move arrives here", async () => {
  const own = left();
  expect(finishRecordAside(own.userData, own.work, () => {})).toBeNull();
  expect(filesOf(own.userData)).toEqual(own.before);

  // Once a record is all aside, another first mate's here is its own.
  expect(await putRecordAside(own.userData, MOVE, quiet)).toBeNull();
  put(own.userData, FILES, "a later first mate");
  const later = filesOf(own.userData);
  expect(finishRecordAside(own.userData, own.work, () => {})).toBeNull();
  expect(filesOf(own.userData)).toEqual(later);

  const at = left();
  system.refuses = holding(at.userData, "firstmate.db");
  await putRecordAside(at.userData, MOVE, quiet);
  system.refuses = () => null;
  put(at.work, ["home-arriving/0b7f9a7e-5f43-4a0e-8d02-6a1c0f7f3e11/arriving.json"], "{}");
  const arriving = filesOf(at.userData);
  expect(finishRecordAside(at.userData, at.work, () => {})).toBeNull();
  expect(filesOf(at.userData)).toEqual(arriving);
});
