import { resolve } from "node:path";
import { isNewerVersion } from "@shared/semver";

/**
 * A first mate moved onto this Mac by a version before its copy went into
 * Applications (docs/devices.md, "The first mate's copy on a Mac"; #1605)
 * still runs from the copy the work keeps in its data folder, which can
 * never update itself. Once the person installed Infinitary into
 * Applications and opened it, that window offers to restart the first mate
 * from its own copy (docs/run.md, "A first mate on the work's kept copy").
 */
export type KeptCopyFacts = {
  /** The copy the work keeps (`readInstalled(...).app`); null where it keeps none. */
  kept: string | null;
  /** The file the first mate's run executes, as macOS says (`runningFile`); null unread. */
  runFile: () => string | null;
  /** This window's own executable. */
  ownProgram: string;
  /** Whether this window's copy is in Applications, where it updates itself. */
  inApplications: boolean;
  /** The kept copy's own version; null when unread. */
  keptVersion: (bundle: string) => Promise<string | null>;
  ownVersion: string;
};

function inside(file: string, bundle: string): boolean {
  return resolve(file).startsWith(`${resolve(bundle)}/`);
}

/**
 * Whether the window offers Restart from this copy: the first mate runs from
 * the work's kept Mac copy, and this window runs from another copy in
 * Applications whose version is not older than the kept one, so the record is
 * never opened by an older version than last ran it.
 */
export async function runsFromKeptCopy(facts: KeptCopyFacts): Promise<boolean> {
  const { kept } = facts;
  if (!kept?.endsWith(".app") || !facts.inApplications) return false;
  const running = facts.runFile();
  if (!running || !inside(running, kept) || inside(facts.ownProgram, kept)) return false;
  const version = await facts.keptVersion(kept);
  return version !== null && !isNewerVersion(version, facts.ownVersion);
}
