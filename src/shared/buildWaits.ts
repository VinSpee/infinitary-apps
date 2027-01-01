import { z } from "zod";
import * as m from "./i18n/messages.generated";
import { CLOUD } from "./runsIn";

/**
 * How many heavy runs wait on each computer a plan's builds may run on
 * (docs/task-graph.md, "Settings picked at approval"). Read apart from the
 * menu's rows, so no row ever waits for a count.
 */

/**
 * One place's wait. `name` is the place as a sentence names it, such as
 * another user on the home computer by that user alone. `waiting` is absent
 * while its line has no current reading: unknown, never none.
 */
export const buildWaitSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  waiting: z.number().int().nonnegative().optional(),
});
export type BuildWait = z.infer<typeof buildWaitSchema>;

/**
 * `plan` is where the plan ran. `builds` is where its builds run with no
 * computer picked, leaving out what Automatic chooses only as each starts.
 */
export const buildWaitsSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    computers: z.array(buildWaitSchema),
    plan: z.string().min(1).optional(),
    builds: z.array(z.string().min(1)),
  }),
  z.object({ ok: z.literal(false), reason: z.enum(["no-menu"]) }),
]);
export type BuildWaits = z.infer<typeof buildWaitsSchema>;
export type ReadBuildWaits = Extract<BuildWaits, { ok: true }>;

/** Whether an answer has anything to show: one place alone gives no Computer row and no line. */
export const buildWaitsChoice = (waits: ReadBuildWaits): boolean => waits.computers.length > 1;

/** The same places with every count unknown, for when they were last read too long ago. */
export const withoutCounts = (waits: ReadBuildWaits): ReadBuildWaits => ({
  ...waits,
  computers: waits.computers.map(({ waiting: _was, ...place }) => place),
});

const waitOf = (waits: ReadBuildWaits | null, id: string) =>
  waits?.computers.find((each) => each.id === id);

/** The line under a computer's name in the menu. */
export function buildWaitWords(waits: ReadBuildWaits | null, id: string): string {
  const waiting = waitOf(waits, id)?.waiting;
  return waiting === undefined
    ? m.buildMenuWaitUnknown()
    : m.buildMenuHeavyRunsWaiting({ count: waiting });
}

/** One sentence for each computer the builds would run on that the plan did not, with both waits. */
export function buildsElsewhereWords(
  waits: ReadBuildWaits | null,
  picked: string | undefined,
): string[] {
  const plan = waits?.plan === undefined ? undefined : waitOf(waits, waits.plan);
  if (!waits || !plan) return [];
  // The home's own language may be another than this window's, and only the sandbox is worded there.
  const named = ({ id, name }: BuildWait) => (id === CLOUD ? m.recordRunsOnCloud() : name);
  const said = ({ waiting }: BuildWait) =>
    waiting === undefined
      ? m.buildMenuWaitUnknownInLine()
      : m.buildMenuHeavyRunsWaiting({ count: waiting });
  return (picked === undefined ? waits.builds : [picked]).flatMap((id) => {
    const place = waitOf(waits, id);
    return place && id !== plan.id
      ? [
          m.buildMenuBuildsElsewhere({
            builds: named(place),
            buildsWait: said(place),
            plan: named(plan),
            planWait: said(plan),
          }),
        ]
      : [];
  });
}
