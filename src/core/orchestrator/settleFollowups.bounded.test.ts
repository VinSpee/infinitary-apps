/**
 * Formal verification, bounded: the rows of tasks filed from a change, on a
 * card the app merges with no click (docs/task-graph.md, "Filed while working
 * on this"). The rule: while that card is open, it lists exactly the tasks
 * filed from its change that are still open, each once, whatever order they
 * are filed and closed, the change merges and the app starts again.
 *
 * Bound: all 60 orders of filing two tasks, closing the first, the merge and
 * one restart, read after every step. Each order drives a real CrewSupervisor
 * (tests/helpers/heldStoryNote.ts), so a test holds only some of them. The
 * merge of another pull request is in settleOwners.autonomy.test.ts, beside
 * the project folder it needs.
 */

import type { Card } from "@shared/cards";
import type { ContributionRoute } from "@shared/contributions";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  tick,
} from "../../../tests/helpers/crewHarness";
import { heldStoryNote } from "../../../tests/helpers/heldStoryNote";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { TaskService } from "../tasks/taskService";
import { CrewFacts } from "./crewFacts";
import type { CrewSupervisor } from "./crewSupervisor";
import { contributionStatusLine, mergedLine, mergedWords, withMergeLine } from "./settleWords";

fakeCrewTimersEachTest();
afterEach(() => {
  vi.restoreAllMocks();
});

const STEPS = ["file A", "close A", "file B", "merge", "restart"] as const;
type Step = (typeof STEPS)[number];

/** Every order of the steps in which A is filed before it closes. */
function orders(left: readonly Step[] = STEPS): Step[][] {
  if (left.length === 0) return [[]];
  return left.flatMap((step) =>
    step === "close A" && left.includes("file A")
      ? []
      : orders(left.filter((other) => other !== step)).map((rest) => [step, ...rest]),
  );
}

const LISTS = /data-followups/g;
/** The key of each task a card lists, in the order drawn. */
const listed = (card: Card | undefined) =>
  [...(card?.body ?? "").matchAll(/data-followup="\w+"[^>]*><span[^>]*>([^<]*)</g)].map(
    (row) => row[1],
  );

type Crew = { supervisor: CrewSupervisor; tasks: TaskService };

const file = ({ supervisor, tasks }: Crew, change: string, title: string) =>
  supervisor.intake.plan({
    title,
    intent: intentOf(title),
    foundOn: tasks.get(change)?.key ?? "",
  });
const drop = ({ tasks }: Crew, id: string) =>
  tasks.close(id, { status: "dropped", reason: "discarded", actor: "captain" });

describe("a card the app merges with no click lists the tasks filed from its change", () => {
  it("covers every order once", () => {
    expect(new Set(orders().map((order) => order.join())).size).toBe(60);
  });

  for (const first of STEPS.filter((step) => step !== "close A"))
    for (const second of STEPS) {
      const some = orders().filter((order) => order[0] === first && order[1] === second);
      if (some.length === 0) continue;
      it(`${first}, then ${second}: lists exactly what is open after every step`, async () => {
        for (const order of some) {
          const h = await heldStoryNote();
          let crew: Crew = h;
          const cardId = (h.note() as Card).id;
          const open = new Map<string, { id: string; key: string }>();
          const step: Record<Step, () => unknown> = {
            "file A": () => open.set("A", file(crew, h.taskId, "Free the needle")),
            "file B": () => open.set("B", file(crew, h.taskId, "Stop the leak")),
            "close A": () => {
              drop(crew, open.get("A")?.id ?? "");
              open.delete("A");
            },
            merge: async () => {
              h.checksPass();
              seedDelivery(crew.tasks, h.taskId, { ci: "green" });
              await crew.supervisor.settling.kept.runMergeAuthorization(h.taskId);
              expect(h.mergePullRequest).toHaveBeenCalled();
            },
            restart: () => {
              crew.supervisor.disposeAll();
              vi.spyOn(CrewFacts.prototype, "taskAutonomy").mockReturnValue(true);
              vi.spyOn(CrewFacts.prototype, "taskDelivery").mockReturnValue("direct-pr");
              const tasks = new TaskService({ db: h.db, strict: true });
              const supervisor = reboot(
                { paths: h.paths, db: h.db, workspace: h.workspace },
                vi.fn(async () => fakeCrewmate()),
                {
                  tasks,
                  checkCi: async () => tasks.get(h.taskId)?.delivery?.ci ?? "pending",
                  mergePullRequest: h.mergePullRequest,
                },
              );
              crew = { supervisor, tasks };
            },
          };
          const done: Step[] = [];
          for (const name of order) {
            await step[name]();
            await tick();
            done.push(name);
            const card = crew.supervisor.cards.get(cardId);
            const at = `${done.join(", ")} (of ${order.join(", ")})`;
            expect(card?.actions, at).toEqual([]);
            expect(listed(card).sort(), at).toEqual([...open.values()].map((t) => t.key).sort());
            expect(card?.body.match(LISTS)?.length ?? 0, at).toBe(open.size > 0 ? 1 : 0);
          }
          expect(crew.tasks.get(h.taskId)?.closedReason, order.join()).toBe("merged");
          expect(crew.supervisor.cards.get(cardId)?.body).toContain(mergedWords("", true).trim());
          crew.supervisor.disposeAll();
          vi.restoreAllMocks();
          await freeSpentMemory();
        }
      });
    }

  it("gains and drops a row without asking for another look", async () => {
    const h = await heldStoryNote();
    const card = () => h.note() as Card;
    const before = card();
    const place = h.supervisor.cards.place(before.id);
    const filed = file(h, h.taskId, "Free the needle");
    await tick();
    expect(listed(card())).toEqual([filed.key]);
    drop(h, filed.id);
    await tick();
    expect(card()).toEqual(before);
    expect(h.supervisor.cards.place(before.id)).toEqual(place);
  });
});

describe("a card that does not show its task's own change being merged", () => {
  it("gains nothing, though a merge line stands on it", async () => {
    const h = await heldStoryNote();
    const { supervisor, tasks, taskId } = h;
    const upstream: ContributionRoute = {
      upstream: { id: 1, fullName: "octo/meter", origin: "https://github.com/octo/meter.git" },
      fork: { id: 2, fullName: "ann/meter", origin: "https://github.com/ann/meter.git" },
      destination: "upstream",
    };
    const merged = mergedLine({ at: Date.now(), onItsOwn: true });
    const words = "<p>Pick the course to take.</p><p>Both keep the crew on schedule.</p>";
    const add = (title: string, body: string, actions: Card["actions"] = []) =>
      supervisor.addFirstmateCard({ taskId, title, body, actions });
    const ids = [
      add("Plain note", words),
      add("Which dial?", words, [{ id: "round", label: "Round", default: true }]),
      add(
        "Sent to its project",
        `${contributionStatusLine({ ...(tasks.get(taskId) as NonNullable<ReturnType<TaskService["get"]>>), contribution: upstream } as never)}${words}`,
      ),
      add("Still up as its task merged", words),
    ];
    supervisor.cards.reviseBody(
      ids[3] as string,
      withMergeLine(supervisor.cards.get(ids[3] as string)?.body ?? "", merged),
    );
    await tick();
    const bodies = () => ids.map((id) => supervisor.cards.get(id)?.body);
    const before = bodies();
    expect(before[3]).toContain(merged);
    const filed = file(h, taskId, "Free the needle");
    await tick();
    expect(listed(h.note())).toEqual([filed.key]);
    expect(bodies()).toEqual(before);
  });
});
