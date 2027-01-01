import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { holdOpen } from "../../../tests/helpers/holdOpenOnWindows";
import {
  destination,
  finished,
  move,
  oldHome,
  ownRecord,
} from "../../../tests/helpers/homeMoveHarness";
import { arrivingHere, openArriving } from "./arrivingState";
import { HOME_MOVE_WORDS } from "./words";

/**
 * Outside issue #2774: on Windows a program that had one file of the placed
 * record open kept a move from being taken back, and nothing said which. Runs
 * on real Windows only (.github/windows-tests/undo-held.yml): no other system
 * refuses to move an open file, so undoMove.bounded.test.ts stands in for it.
 */

// Real git and PowerShell, each several times slower to start on Windows than on a Mac.
const TIMEOUT_MS = 120_000;

describe.runIf(process.platform === "win32")(
  "a move taken back while a program has a file open",
  () => {
    it.each([
      ["a first mate wrote on it", true],
      ["no first mate opened it", false],
    ])(
      "names that file on both computers where %s, and finishes once the program lets go",
      async (_who, wrote) => {
        const talk = ["crewmates", "task-1", "sessions", "one.jsonl"];
        const note = ["crewmates", "made-here", "note.txt"];
        let holder: Awaited<ReturnType<typeof holdOpen>> | undefined;
        const to = destination(async () => {
          if (wrote) {
            expect(await openArriving(to.homeData)).toBeNull();
            mkdirSync(join(to.homeData, "crewmates", "made-here"));
            writeFileSync(join(to.homeData, ...note), "asked on the new computer\n");
          }
          holder = await holdOpen(join(to.homeData, ...talk));
          return false;
        });
        ownRecord(to);
        const { outgoing, progress } = move(oldHome(), to);
        await outgoing.start("mini");
        const held = join(to.homeData, ...talk);
        await vi.waitFor(
          () => expect(progress.at(-1)?.text).toBe(HOME_MOVE_WORDS.undoHeld("Mac mini", held)),
          { timeout: 60_000 },
        );
        expect(progress.at(-1)?.move?.steps.at(-1)?.state).toBe("waiting");
        expect(await arrivingHere(to.homeData)).toEqual({ doing: "undoing", held });

        await holder?.letGo();
        const { stage, text } = await finished(progress);
        expect(stage).toBe("failed");
        expect(readFileSync(join(to.homeData, "firstmate.db"), "utf8")).toBe(
          "the mini's own record",
        );
        expect(await openArriving(to.homeData)).toBeNull();
        if (!wrote) {
          expect(text).toContain("with nothing lost");
          return;
        }
        const [id] = readdirSync(join(to.homeData, "moved-away"));
        const kept = join(to.homeData, "moved-away", id as string);
        expect(text).toContain(`is kept there, in ${kept}.`);
        expect(readFileSync(join(kept, "made-since", ...note), "utf8")).toBe(
          "asked on the new computer\n",
        );
      },
      TIMEOUT_MS,
    );
  },
);
