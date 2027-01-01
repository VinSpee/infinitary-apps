import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import { writePrivate } from "../devices/identity";
import type { DataRefusal } from "../storage/dataFolderRefusal";
import { arriveUnderWay } from "./arrivingState";
import { heldFile, heldIn } from "./heldFile";
import { HOME_MOVING, RECORD_LEAVING, setAsideRecord, WAY_BACK_KEY } from "./record";

/**
 * How long a first mate that moved away tries to set its record aside before
 * this computer goes on without it: long enough for a scan of a file it just
 * closed, short enough that following the new home does not wait on a program
 * that keeps one open.
 */
const TRIES = { everyMs: 500, limitMs: 15_000 };

/** The folder of a move whose mark does not read. */
const UNNAMED_MOVE = "left-record";

const markSchema = z.object({ move: z.string().regex(/^[\w-]{1,64}$/) });

function markedMove(userData: string): string | null {
  try {
    return markSchema.parse(JSON.parse(readFileSync(join(userData, RECORD_LEAVING), "utf8"))).move;
  } catch (caught) {
    return (caught as NodeJS.ErrnoException).code === "ENOENT" ? null : UNNAMED_MOVE;
  }
}

/** One try; answers the path that could not move, or null once all of it is aside. */
function trySetAside(userData: string, move: string, log: (line: string) => void): string | null {
  try {
    setAsideRecord(userData, move, [HOME_MOVING, WAY_BACK_KEY]);
    return null;
  } catch (caught) {
    // i18n-exempt: a log line, never shown
    log(`could not set the moved record aside: ${String(caught)}`);
    return heldIn(caught) ?? (caught as NodeJS.ErrnoException | undefined)?.path ?? userData;
  }
}

/**
 * Sets the record of a first mate that moved away aside (`setAsideRecord`),
 * trying again while something holds a file of it, as Windows refuses to move
 * an open one. `close` lets go of this program's own hold on it before each
 * try. The record is marked first (`RECORD_LEAVING`), so one that stays,
 * whole or in part, is finished by a later start (`finishRecordAside`).
 * Answers null once all of it is aside, or the file that could not move.
 */
export async function putRecordAside(
  userData: string,
  move: string,
  {
    close,
    log,
    tries = TRIES,
  }: {
    close?: () => void;
    log: (line: string) => void;
    tries?: { everyMs: number; limitMs: number };
  },
): Promise<string | null> {
  try {
    writePrivate(join(userData, RECORD_LEAVING), `${JSON.stringify({ move })}\n`);
  } catch (caught) {
    // i18n-exempt: a log line, never shown
    log(`could not mark the moved record: ${String(caught)}`);
  }
  const until = performance.now() + tries.limitMs;
  for (;;) {
    try {
      close?.();
    } catch (caught) {
      // The set-aside goes on: only Windows refuses to move a file still open, and it says so itself.
      // i18n-exempt: a log line, never shown
      log(`could not close the moved record: ${String(caught)}`);
    }
    const refused = trySetAside(userData, move, log);
    if (!refused) return null;
    if (performance.now() >= until) return heldFile(refused);
    await wait(tries.everyMs);
  }
}

/**
 * Finishes setting aside a record an earlier start left in place, in one try.
 * Answers null when none is left, or the path that could not move. Nothing is
 * touched while a move arrives here (`workDir` is this computer's work
 * folder): that move sets aside, or puts back, what it found.
 */
export function finishRecordAside(
  userData: string,
  workDir: string,
  log: (line: string) => void,
): string | null {
  const move = markedMove(userData);
  if (move === null || arriveUnderWay(workDir)) return null;
  return trySetAside(userData, move, log);
}

/**
 * The record of a first mate that moved away is still in place, so no first
 * mate starts here over it: it would open the old record as its own
 * (docs/devices.md, "The computer it leaves").
 */
export class RecordLeftError extends Error {
  constructor(readonly path: string) {
    // i18n-exempt: the error's own message, read only in a log; the window reads `refusal`
    super(`The record of a first mate that moved away is still here: ${path}.`);
    this.name = "RecordLeftError";
  }

  /** Read when the window shows it, in the language the app speaks then. */
  get refusal(): DataRefusal {
    return {
      title: m.devicesRecordLeftTitle(),
      message: m.devicesRecordLeft({ path: this.path }),
      next: m.devicesRecordLeftNext(),
    };
  }
}
