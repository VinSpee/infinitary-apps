import { z } from "zod";
import type { TaskEventStore } from "../storage/taskEventStore";

/** What a takeover did with a started task, on its timeline for a later one: the computer and folder that have what it left behind. */
const takeoverSchema = z.object({
  back: z.boolean(),
  computer: z.string(),
  folder: z.string(),
  commits: z.array(z.string()),
});
export type Takeover = z.infer<typeof takeoverSchema>;

export function lastTakeover(
  events: Pick<TaskEventStore, "latestWithObject">,
  taskId: string,
): Takeover | undefined {
  return takeoverSchema.safeParse(
    events.latestWithObject(taskId, "note", "takeover")?.data?.takeover,
  ).data;
}
