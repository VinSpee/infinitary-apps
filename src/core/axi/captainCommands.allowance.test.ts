import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { QuotaProviderView } from "@shared/quota";
import { describe, expect, it, vi } from "vitest";
import { parseClaudeUsage } from "../quota/providers/claude";
import { type CaptainConnection, captainAxi } from "./captainCommands";
import { answerTaskAxiCommand } from "./cli";

/**
 * INF-13732, found while fixing INF-7492: the command's allowance rows read a
 * provider's first window, and Claude's windows arrive sorted by id, so with
 * extra usage switched on the row read extra usage - 0% with no pace and no
 * reset once it was spent, the credits' share while it was not - even while
 * the plan had room. Each Claude reading here is the recorded vendor answer
 * (`tests/fixtures/quota-credits/claude-usage.json`: weekly 61% used, the
 * Fable weekly 66% used) with a session 20% used and extra usage set as named.
 */

const HOUR = 60 * 60_000;
const NOW = Date.parse("2026-11-20T09:00:00Z");
const SESSION_RESET = NOW + 3 * HOUR;
const WEEKLY_RESET = NOW + 4 * 24 * HOUR + 3 * HOUR;
const FIXTURE = JSON.parse(
  readFileSync(join(__dirname, "../../../tests/fixtures/quota-credits/claude-usage.json"), "utf8"),
);

function claudeReading(
  extraUsed: number | undefined,
  used: { session: number; week: number } = { session: 20, week: 61 },
): QuotaProviderView {
  const json = structuredClone(FIXTURE);
  const week = new Date(WEEKLY_RESET).toISOString();
  json.seven_day.utilization = used.week;
  json.seven_day.resets_at = week;
  for (const limit of json.limits) {
    limit.resets_at = week;
    if (limit.kind === "weekly_all") limit.percent = used.week;
  }
  json.limits.unshift({
    kind: "session",
    group: "session",
    percent: used.session,
    severity: "normal",
    resets_at: new Date(SESSION_RESET).toISOString(),
    scope: null,
    is_active: true,
  });
  if (extraUsed !== undefined)
    json.extra_usage = {
      ...json.extra_usage,
      is_enabled: true,
      monthly_limit: 5000,
      used_credits: extraUsed * 50,
      utilization: extraUsed,
      currency: "USD",
      spend_limit_reached: extraUsed >= 100,
    };
  return {
    provider: "claude",
    label: "Claude",
    status: "ok",
    stale: false,
    measuredAt: NOW,
    ...parseClaudeUsage(json, NOW),
  };
}

function connectionWith(row: QuotaProviderView): CaptainConnection {
  const values: Record<string, unknown> = {
    "inf:cards:list": [],
    "inf:tasks:board": { tasks: [], projects: [], at: NOW },
    "inf:crew:counts": { working: 0, idle: 0, queued: 0 },
    "inf:quota:snapshot": { providers: [row] },
  };
  return {
    call: async (_command, _op, input) => ({
      kind: "answer",
      answer: { data: { value: values[(input as { channel: string }).channel] } },
    }),
  } as CaptainConnection;
}

/** The rows as the allowance command prints them, and as the bare command's home view holds them. */
async function rowsOf(row: QuotaProviderView): Promise<{ command: unknown; home: unknown }> {
  const connection = connectionWith(row);
  const tool = captainAxi("0.0.0", async () => connection);
  const answer = await answerTaskAxiCommand(tool, ["allowance", "--json"]);
  const home = (await tool.home?.(connection)) as Record<string, unknown>;
  return { command: JSON.parse(answer?.stdout ?? "{}").allowance, home: home.allowance };
}

describe("the command's allowance rows", () => {
  it.each([
    ["switched on and spent", 100],
    ["switched on with credits left", 30],
    ["switched off", undefined],
  ])(
    "read Claude's plan, its weekly window with the least left, while extra usage is %s",
    async (_state, extraUsed) => {
      const reading = claudeReading(extraUsed);
      const weekly = reading.windows.find((window) => window.id === "seven_day");
      const { command, home } = await rowsOf(reading);
      // 61% of the week used with 41% of its time gone is ahead of pace.
      const expected = [
        { provider: "Claude", left: "39%", pace: "ahead", resets: weekly?.resetText },
      ];
      expect(weekly?.resetText).toMatch(/^resets /);
      expect(command).toEqual(expected);
      expect(home).toEqual(expected);
    },
  );

  it("names the reset of the spent window that resets last once the plan is spent", async () => {
    const reading = claudeReading(100, { session: 100, week: 100 });
    const weekly = reading.windows.find((window) => window.id === "seven_day");
    const session = reading.windows.find((window) => window.id === "five_hour");
    const { command } = await rowsOf(reading);
    expect(weekly?.resetText).not.toBe(session?.resetText);
    expect(command).toMatchObject([{ provider: "Claude", left: "0%", resets: weekly?.resetText }]);
  });

  // Issue #646: a five-hour reading outlives its own reset until the next
  // report, and its 0% is no longer what the account has left.
  it("leaves out an Antigravity five-hour reading once its reset passes", async () => {
    const reset = NOW + HOUR;
    const reading: QuotaProviderView = {
      provider: "antigravity",
      label: "Antigravity",
      status: "ok",
      stale: false,
      measuredAt: NOW,
      windows: [
        {
          id: "model:gemini:5h",
          label: "session (Gemini)",
          percentRemaining: 0,
          resetsAtMs: reset,
          resetText: "resets 10:00am",
        },
        {
          id: "model:gemini:7d",
          label: "weekly (Gemini)",
          percentRemaining: 80,
          resetsAtMs: WEEKLY_RESET,
          resetText: "resets Tue",
        },
      ],
    };
    using now = vi.spyOn(Date, "now").mockReturnValue(reset - 1);
    expect((await rowsOf(reading)).command).toMatchObject([
      { left: "0%", resets: "resets 10:00am" },
    ]);
    now.mockReturnValue(reset);
    const { command, home } = await rowsOf(reading);
    expect(command).toMatchObject([{ left: "80%", resets: "resets Tue" }]);
    expect(home).toEqual(command);
  });
});
