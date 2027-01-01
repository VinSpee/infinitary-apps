import { describe, expect, it } from "vitest";
import { type KeptCopyFacts, runsFromKeptCopy } from "./keptCopyRun";

// A first mate moved onto a Mac before its copy went into Applications runs from the work's kept
// copy and cannot update itself (#1605); the copy the person installed into Applications offers to
// restart it from itself (docs/run.md, "A first mate on the work's kept copy").

const KEPT = "/Users/kai/Library/Application Support/Infinitary/work/app/Infinitary.app";
const INSTALLED = "/Applications/Infinitary.app/Contents/MacOS/Infinitary";

function facts(over: Partial<KeptCopyFacts> = {}): KeptCopyFacts {
  return {
    kept: KEPT,
    runFile: () => `${KEPT}/Contents/MacOS/Infinitary Background`,
    ownProgram: INSTALLED,
    inApplications: true,
    keptVersion: async () => "0.8.20",
    ownVersion: "0.8.26",
    ...over,
  };
}

describe("runsFromKeptCopy", () => {
  it("offers the restart from a copy in Applications beside a first mate on the kept copy", async () => {
    expect(await runsFromKeptCopy(facts())).toBe(true);
    expect(await runsFromKeptCopy(facts({ keptVersion: async () => "0.8.26" }))).toBe(true);
  });

  it("offers nothing where the first mate already runs from another copy", async () => {
    const placed = "/Users/kai/Applications/Infinitary.app/Contents/MacOS/Infinitary Background";
    expect(await runsFromKeptCopy(facts({ runFile: () => placed }))).toBe(false);
    expect(await runsFromKeptCopy(facts({ runFile: () => null }))).toBe(false);
    // A sibling folder whose name only starts like the kept copy's is another copy.
    expect(await runsFromKeptCopy(facts({ runFile: () => `${KEPT} 2/Contents/MacOS/x` }))).toBe(
      false,
    );
  });

  it("offers nothing from a copy that could not update the first mate either", async () => {
    expect(await runsFromKeptCopy(facts({ inApplications: false }))).toBe(false);
    expect(await runsFromKeptCopy(facts({ ownProgram: `${KEPT}/Contents/MacOS/Infinitary` }))).toBe(
      false,
    );
    expect(await runsFromKeptCopy(facts({ kept: null }))).toBe(false);
    expect(await runsFromKeptCopy(facts({ kept: "/opt/Infinitary.AppImage" }))).toBe(false);
  });

  it("never offers a copy older than the one the record last ran on, or one it cannot compare", async () => {
    expect(await runsFromKeptCopy(facts({ keptVersion: async () => "0.8.27" }))).toBe(false);
    expect(await runsFromKeptCopy(facts({ keptVersion: async () => null }))).toBe(false);
  });
});
