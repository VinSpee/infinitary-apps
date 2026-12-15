import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CREW_ACCOUNT_ID, type CrewLogin, seedCrewLogin } from "../scripts/bench/crewLogin.ts";
import { claudeAccountFolder } from "../scripts/evals/runner.ts";
import { ownFolderFor } from "../src/core/claude/claudeAuth.ts";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * A live benchmark attempt runs on the Claude login of the crewmate's client that started it, with
 * no sign-in of its own, as a live evaluation's Claude role does (INF-13665: "runs a live Claude
 * attempt with no browser sign-in, on the Claude login of the crewmate's own client as the crew
 * evaluations do"; docs/account-evaluation.md, "The Claude crewmate's client").
 */

/** A crewmate client's folder as Connect names an account's own (`ownFolderFor`), in a scratch home. */
function crewFolder(): { home: string; folder: string } {
  const home = scratchDir("infinitary-bench-home-");
  return { home, folder: ownFolderFor(join(home, ".claude"), "acct_5e1d93c2") };
}

const underClient = (folder: string): CrewLogin => ({ folder, underClient: () => true });

describe("a live attempt's Claude login", () => {
  it("is the crewmate client's own folder, as a live evaluation's lease reads it", () => {
    const state = scratchDir("infinitary-bench-state-");
    const { folder } = crewFolder();
    seedCrewLogin(state, underClient(folder));
    // The evaluations' own check: an enabled Claude account, no cut-off, whose folder the vault,
    // with the backend production binds through, resolves to the crewmate client's.
    expect(claudeAccountFolder(state, CREW_ACCOUNT_ID, folder)).toBe(folder);
  });

  it("refuses a crewmate client on the Terminal's own login", () => {
    const state = scratchDir("infinitary-bench-state-");
    const { home } = crewFolder();
    expect(() => seedCrewLogin(state, underClient(join(home, ".claude")))).toThrow(
      /not on an account's own folder/,
    );
    expect(existsSync(join(state, "accounts", "registry.json"))).toBe(false);
  });

  it("refuses outside a Claude crewmate's client, before any account is written", () => {
    const state = scratchDir("infinitary-bench-state-");
    const { folder } = crewFolder();
    expect(() => seedCrewLogin(state, { folder, underClient: () => false })).toThrow(
      /runs under a Claude crewmate's own client/,
    );
    expect(existsSync(join(state, "accounts"))).toBe(false);
  });
});
