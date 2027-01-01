import type { RequiredActionStatus } from "@shared/requiredActions";
import { describe, expect, it } from "vitest";
import { openTerminalWords } from "./openTerminals";

/** INF-25134: an update names the terminals it ends before the captain's click. */
describe("the terminals an update ends", () => {
  const on = (title: string, computer?: string) => ({
    title,
    requiredAction: {
      ...(computer ? { run: { id: `run-${title}`, computer } } : {}),
    } as RequiredActionStatus,
  });
  const rows = [
    on("Rebuild the system", "this-mac"),
    on("Sign in to the registry", "box"),
    on("Turn on the relay"),
    { title: "Fix the footer" },
  ];

  it("names each step whose command still runs, on the computer that updates", () => {
    const every = openTerminalWords(rows);
    for (const title of ["Rebuild the system", "Sign in to the registry"])
      expect(every).toContain(title);
    for (const title of ["Turn on the relay", "Fix the footer"]) expect(every).not.toContain(title);
    const box = openTerminalWords(rows, "box");
    expect(box).toContain("Sign in to the registry");
    expect(box).not.toContain("Rebuild the system");
  });

  it("says nothing where none is open", () => {
    expect(openTerminalWords(rows, "laptop")).toBeNull();
    expect(openTerminalWords(rows.slice(2))).toBeNull();
  });
});
