import { expect, it } from "vitest";
import { phoneGapProblems } from "../scripts/check-phone-gaps.ts";
import { checkSteps } from "../scripts/check-quick.ts";

it("requires a reason exactly for a published view request not generated for phones", () => {
  const channel = "inf:settings:example";
  const reason = { [channel]: "task: INF-42 — Bring the example setting to the phones." };
  const states: {
    request: Parameters<typeof phoneGapProblems>[0];
    phone: boolean;
    withoutReason: string | null;
    withReason: string | null;
  }[] = [
    { request: {}, phone: false, withoutReason: null, withReason: "is no longer a request" },
    { request: {}, phone: true, withoutReason: null, withReason: "is no longer a request" },
    {
      request: { [channel]: { reach: "home" } },
      phone: false,
      withoutReason: null,
      withReason: "is no longer a view request",
    },
    {
      request: { [channel]: { reach: "home" } },
      phone: true,
      withoutReason: null,
      withReason: "is now generated for the phones",
    },
    {
      request: { [channel]: { reach: "views" } },
      phone: false,
      withoutReason: "no reason",
      withReason: null,
    },
    {
      request: { [channel]: { reach: "views" } },
      phone: true,
      withoutReason: null,
      withReason: "is now generated for the phones",
    },
  ];
  for (const { request, phone, withoutReason, withReason } of states) {
    const generated = new Set(phone ? [channel] : []);
    for (const [reasons, problem] of [
      [{}, withoutReason],
      [reason, withReason],
    ] as const) {
      const found = phoneGapProblems(request, generated, reasons);
      if (problem === null) expect(found).toEqual([]);
      else expect(found).toEqual([expect.stringContaining(`${channel}: ${problem}`)]);
    }
  }
});

it("includes the gap check in a quick check even when no generator runs", () => {
  const steps = checkSteps({ touched: [], generators: [], base: "HEAD", committed: false }).flat();
  expect(steps).toContainEqual({
    label: "phone request gaps",
    command: "node",
    args: ["scripts/check-phone-gaps.ts"],
  });
});
