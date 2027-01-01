import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { holdOpen } from "../../../tests/helpers/holdOpenOnWindows";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { openDatabase } from "../storage/db";
import { finishRecordAside, putRecordAside } from "./leaveRecord";
import { RECORD_LEAVING } from "./record";

/**
 * INF-24173, from outside issue 2774: on Windows a first mate that moved away
 * left its record in place, since its own process still had the database open.
 * Runs on real Windows only (.github/windows-tests/leave-record.yml): no other
 * system refuses to move an open file, so leaveRecord.bounded.test.ts stands
 * in for it everywhere else.
 */

// PowerShell takes several seconds to start on a busy Windows runner.
const TIMEOUT_MS = 120_000;
const MOVE = "7c0f4b52-3f0e-4e0f-9d53-1f8f5a4f2f10";

function record() {
  const userData = scratchDir("infinitary-leave-record-");
  const db = openDatabase(userData);
  onTestFinished(() => void db.close());
  mkdirSync(join(userData, "crewmates", "t1"), { recursive: true });
  writeFileSync(join(userData, "crewmates", "t1", "review.txt"), "reviewed\n");
  return { userData, db, aside: join(userData, "moved-away", MOVE) };
}

describe.runIf(process.platform === "win32")("a moved record on Windows", () => {
  it(
    "goes aside whole once its own database is closed, which it refuses while open",
    async () => {
      const { userData, db, aside } = record();
      const once = { log: () => {}, tries: { everyMs: 1, limitMs: 0 } };

      expect(await putRecordAside(userData, MOVE, once)).toBe(join(userData, "firstmate.db"));
      expect(existsSync(join(userData, "firstmate.db"))).toBe(true);

      expect(
        await putRecordAside(userData, MOVE, { ...once, close: () => void db.close() }),
      ).toBeNull();
      expect(existsSync(join(aside, "firstmate.db"))).toBe(true);
      expect(readFileSync(join(aside, "crewmates", "t1", "review.txt"), "utf8")).toBe("reviewed\n");
      expect(readdirSync(userData)).toEqual(["moved-away"]);
    },
    TIMEOUT_MS,
  );

  it(
    "names the file another program holds, and the next look finishes once it lets go",
    async () => {
      const { userData, db, aside } = record();
      const held = join(userData, "crewmates", "t1", "review.txt");
      const holder = await holdOpen(held);

      expect(
        await putRecordAside(userData, MOVE, {
          close: () => void db.close(),
          log: () => {},
          tries: { everyMs: 50, limitMs: 200 },
        }),
      ).toBe(held);
      expect(existsSync(join(userData, RECORD_LEAVING))).toBe(true);

      await holder.letGo();
      expect(finishRecordAside(userData, join(userData, "work"), () => {})).toBeNull();
      expect(readFileSync(join(aside, "crewmates", "t1", "review.txt"), "utf8")).toBe("reviewed\n");
      expect(readdirSync(userData)).toEqual(["moved-away"]);
    },
    TIMEOUT_MS,
  );
});
