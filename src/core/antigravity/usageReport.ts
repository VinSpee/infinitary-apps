import type { PushedWindow } from "../quota/pushedQuota";

/**
 * Reads the Antigravity program's print-mode usage report
 * (`agy -p /usage --output-format json`): one JSON document whose
 * `command.data.groups` each name a group of models and hold its limits
 * (`buckets`), each with a `window` ("weekly", and "5h" on paid Google AI
 * plans), the `remaining_fraction` of it and its `reset_time`. Within a
 * group the models share its limits, and each group's limits are its own
 * (Google's "Gemini Models" and "Claude and GPT models"), so each of a
 * group's limits becomes a window scoped to that group's models
 * (`groupWindowId`), never one window for the whole account (docs/quota.md,
 * "A hold on one model"). A limit of another length is left out of the
 * windows, and a report with no limit of a known length, or one whose groups
 * or limits are not lists, reads as nothing, never as an empty allowance, so
 * the last reading stays.
 */

/**
 * One limit the report names, whatever its window: how much of it is left,
 * as a percent, and when it resets. A limit is kept here by its numbers
 * alone, so one of a length the meters leave off still holds its models.
 */
export type UsageLimit = { leftPercent: number; resetsAt?: number };

/**
 * One group of the report: its name as the report gives it, the model
 * families it names (`familiesOf`), and every limit it holds, of any window.
 */
export type UsageGroup = { name: string; families: string[]; limits: UsageLimit[] };

/**
 * Every group the report names that names at least one model family, or
 * undefined when the answer is not the usage report or names no such group.
 */
export function parseUsageGroups(stdout: string): UsageGroup[] | undefined {
  const report = parse(stdout);
  if (report?.command?.name !== "usage") return undefined;
  const out: UsageGroup[] = [];
  const groups = report.command.data?.groups;
  for (const group of (Array.isArray(groups) ? groups : []) as (Group | null)[]) {
    if (typeof group?.name !== "string") continue;
    const families = familiesOf(group.name, group.description);
    if (families.length === 0) continue;
    const limits: UsageLimit[] = [];
    for (const value of Array.isArray(group.buckets) ? group.buckets : []) {
      const limit = readLimit(value);
      if (limit) limits.push(limit);
    }
    out.push({ name: group.name, families, limits });
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Each group's weekly and five-hour limits as windows scoped to the group's
 * models, so the Antigravity row shows a meter for each, named by the
 * families it bounds (`pushedProviderViews`), and routing reads a model by
 * its own group's room.
 */
export function parseUsageReport(stdout: string, now: number): PushedWindow[] | undefined {
  const report = parse(stdout);
  if (report?.command?.name !== "usage") return undefined;
  const windows = new Map<string, PushedWindow>();
  const groups = report.command.data?.groups;
  for (const group of (Array.isArray(groups) ? groups : []) as (Group | null)[]) {
    if (typeof group?.name !== "string") continue;
    const families = familiesOf(group.name, group.description);
    if (families.length === 0) continue;
    for (const bucket of Array.isArray(group.buckets) ? group.buckets : []) {
      const window = readBucket(bucket, families, now);
      if (window && !windows.has(window.windowId)) windows.set(window.windowId, window);
    }
  }
  return windows.size > 0 ? [...windows.values()] : undefined;
}

/**
 * The window id a group's limit is kept under: a model scope naming the
 * group's families and the limit's length, `model:claude+gpt:7d`, which the
 * quota scopes read as bounding only models of those families
 * (`scopeAppliesToModel`).
 */
export function groupWindowId(families: readonly string[], length: "7d" | "5h"): string {
  return `model:${[...families].sort().join("+")}:${length}`;
}

/**
 * A model's family: the first word of its id (`claude` in
 * `claude-opus-5-5`, `gemini` in `gemini-4-hydrogen`), lower case.
 */
export function familyOf(model: { id: string }): string {
  return words(model.id)[0] ?? "";
}

/**
 * The group a model belongs to: the first whose name or "Models within this
 * group" line names the model's family; undefined when none does.
 */
export function groupOf(
  model: { id: string },
  groups: readonly UsageGroup[],
): UsageGroup | undefined {
  const family = familyOf(model);
  return family ? groups.find((group) => group.families.includes(family)) : undefined;
}

/**
 * When a spent allowance comes back, by the report: the latest reset among
 * the limits with nothing left whose reset is still ahead, since work runs
 * again only once each spent limit has reset. Undefined while every limit
 * has room, or a spent one names no reset ahead, so there is nothing to end
 * a hold.
 */
export function spentUntil(limits: readonly UsageLimit[], now: number): number | undefined {
  let until: number | undefined;
  for (const limit of limits) {
    if (limit.leftPercent > 0 || limit.resetsAt === undefined || limit.resetsAt <= now) continue;
    until = Math.max(until ?? 0, limit.resetsAt);
  }
  return until;
}

/**
 * What a turn that ended the way the program ends a failed one holds, by
 * the report: a model of a group the report names is held on that group's
 * own limits alone, with the group's name (`limit`), so a spent group never
 * holds a model of another; a model no group names, or no model, holds the
 * account on every limit the report names. Undefined when what it is read
 * against has room or names no reset ahead.
 */
export function spentHold(
  groups: readonly UsageGroup[],
  model: { id: string } | undefined,
  now: number,
): { resetsAt: number; limit?: string } | undefined {
  const group = model ? groupOf(model, groups) : undefined;
  if (group) {
    const resetsAt = spentUntil(group.limits, now);
    return resetsAt === undefined ? undefined : { resetsAt, limit: group.name };
  }
  const resetsAt = spentUntil(
    groups.flatMap((each) => each.limits),
    now,
  );
  return resetsAt === undefined ? undefined : { resetsAt };
}

/** Words of a group's name and its listing line that name no family. */
const NOT_FAMILIES: ReadonlySet<string> = new Set(["models", "model", "and", "group"]);

/**
 * The families a group names: the words of its name, and the first word of
 * each model its description lists after "Models within this group:"
 * ("Claude Opus, Claude Sonnet, GPT-OSS" names claude and gpt).
 */
function familiesOf(name: string, description: unknown): string[] {
  const families = new Set(words(name).filter((word) => !NOT_FAMILIES.has(word)));
  if (typeof description === "string") {
    const listed = /models within this group:(.*)$/im.exec(description)?.[1] ?? "";
    for (const item of listed.split(",")) {
      const first = words(item)[0];
      if (first && !NOT_FAMILIES.has(first)) families.add(first);
    }
  }
  return [...families].filter((word) => /^[a-z]/.test(word));
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

type Group = { name?: unknown; description?: unknown; buckets?: unknown };

type Bucket = { window?: unknown; remaining_fraction?: unknown; reset_time?: unknown };

type UsageReport = {
  command?: {
    name?: unknown;
    data?: { groups?: unknown };
  };
};

function parse(stdout: string): UsageReport | undefined {
  try {
    const value: unknown = JSON.parse(stdout);
    return typeof value === "object" && value !== null ? (value as UsageReport) : undefined;
  } catch {
    return undefined;
  }
}

function readLimit(value: unknown): UsageLimit | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const bucket = value as Bucket;
  const remaining = bucket.remaining_fraction;
  if (typeof remaining !== "number" || !Number.isFinite(remaining)) return undefined;
  const resetsAt =
    typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : Number.NaN;
  return {
    leftPercent: 100 * Math.min(1, Math.max(0, remaining)),
    ...(Number.isNaN(resetsAt) ? {} : { resetsAt }),
  };
}

/**
 * The program's window names the meters show, by the length each one is. A
 * Map, so a name such as "constructor" finds nothing rather than an object's
 * own inherited member.
 */
const WINDOWS: ReadonlyMap<string, "7d" | "5h"> = new Map([
  ["weekly", "7d"],
  ["5h", "5h"],
]);

function readBucket(
  value: unknown,
  families: readonly string[],
  now: number,
): PushedWindow | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const bucket = value as Bucket;
  if (typeof bucket.window !== "string") return undefined;
  const length = WINDOWS.get(bucket.window);
  const remaining = bucket.remaining_fraction;
  if (!length || typeof remaining !== "number" || !Number.isFinite(remaining)) return undefined;
  const utilization = Math.min(1, Math.max(0, 1 - remaining));
  const resetsAt =
    typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : Number.NaN;
  return {
    windowId: groupWindowId(families, length),
    status: utilization >= 1 ? "rejected" : "allowed",
    utilization,
    ...(Number.isNaN(resetsAt) ? {} : { resetsAt }),
    at: now,
  };
}
