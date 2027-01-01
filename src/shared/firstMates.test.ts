import { describe, expect, it } from "vitest";
import { type FirstMatesView, OWN_FIRST_MATE, opensFirstMates } from "./firstMates";

/**
 * When the top line opens Your first mates (docs/view.md, "The switcher"):
 * the approved plan shows it in every window, but on an untouched first
 * mate, one beside a command and one under an organization's rule.
 */
describe("the top line's button", () => {
  const row = (id: string, shown = false): FirstMatesView["rows"][number] => ({
    id,
    name: id,
    own: id === OWN_FIRST_MATE,
    reach: shown ? "shown" : "answers",
    runsWork: false,
    listedAsWork: false,
  });
  const only = (id: string, more: Partial<FirstMatesView> = {}): FirstMatesView => ({
    shown: id,
    rows: [row(id, true)],
    joinsByAddress: true,
    keeps: true,
    ...more,
  });

  it("opens on this computer's own only first mate, once a join keeps it", () => {
    expect(opensFirstMates(only(OWN_FIRST_MATE))).toBe(true);
    // Untouched, or beside a command: a join replaces it.
    expect(opensFirstMates(only(OWN_FIRST_MATE, { keeps: false }))).toBe(false);
    expect(opensFirstMates(only(OWN_FIRST_MATE, { organizationAllows: ["phones"] }))).toBe(false);
    expect(opensFirstMates(null)).toBe(false);
  });

  it("opens while the window controls another computer's, one kept or several", () => {
    expect(opensFirstMates(only("pro"))).toBe(true);
    const both = [row(OWN_FIRST_MATE), row("pro", true)];
    expect(opensFirstMates(only("pro", { rows: both, keeps: false }))).toBe(true);
  });
});
