import type { CrewSupervisor } from "@core/orchestrator/crewSupervisor";
import { ComputerLoads, placedPriorities, placedRebuilds } from "@core/placed/computerLoads";
import { placesDueOn, placesHeld } from "@core/placed/movedPlaces";
import type { CardStore } from "@core/storage/cardStore";
import { keptLoadRunOf } from "@core/tasks/keptLoadRuns";
import { movingOffLine } from "@core/tasks/movingOffLine";
import { seedTask } from "@core/tasks/seedTask";
import type { TaskService } from "@core/tasks/taskService";
import type { Card } from "@shared/cards";
import type { LoadSnapshot } from "@shared/load";
import type { PlanPart } from "@shared/planParts";
import { RESOURCE_REFRESH_MS } from "@shared/resources";
import { expect, vi } from "vitest";
import type { scaleMeter } from "./scaleWork";
import { seedDelivery } from "./taskDelivery";

const HOME = "Studio";
const LINE: LoadSnapshot = {
  runs: [
    {
      id: "ca5b9ada-aff3-452b-a4ce-a7cd92324237",
      taskId: "placed-0",
      demand: { cpu: 4, memoryBytes: 4096 * 1024 ** 2 },
      state: "waiting",
      ahead: 0,
    },
  ],
};

let orders = 0;

/** The home's reader of one work computer's line, over the record as `homeDevices.ts` composes it. */
export const scaleLine = (tasks: TaskService) =>
  new ComputerLoads({
    local: { snapshot: () => ({ runs: [] }), taskIds: () => [], reconsider: () => {} },
    work: {
      ask: async () => {
        orders++;
        return LINE;
      },
      inReach: () => true,
      takesCurrentWork: () => true,
      onWorkDevice: () => () => {},
    },
    changed: () => tasks.invalidatePresentation("computer-loads"),
    now: () => Date.now(),
    overrides: (id) => tasks.passingOverridesForComputer(id, "load-line"),
    moving: (id) => movingOffLine(tasks, id),
    priority: (id) => tasks.get(id)?.priority,
    priorities: (id) => placedPriorities(tasks, id),
    rebuilds: (id) => placedRebuilds(tasks, id, () => false),
    ended: (id, runs, at) =>
      tasks.keepLoadRuns(
        runs.map((run) => ({ taskId: run.taskId, run: keptLoadRunOf(run, id, at) })),
      ),
    places: {
      due: (id) => placesDueOn(tasks, id, Date.now()),
      held: (ids) => placesHeld(tasks, ids),
      takes: () => true,
    },
  });

/**
 * What a shown plan card repeats every four seconds: the waits where its
 * builds may run, and the order behind them to the computer the plan ran on.
 */
export async function measureBuildWaits(
  { measure, payload }: ReturnType<typeof scaleMeter>,
  supervisor: CrewSupervisor,
  tasks: TaskService,
  cardStore: CardStore,
  line: ComputerLoads,
  computerId: string,
  settled: () => Promise<void>,
) {
  const id = "plan";
  const cardId = `card-${id}`;
  seedTask(tasks, {
    id,
    title: "Plan the meter",
    status: "idle",
    deviceId: computerId,
  });
  seedDelivery(tasks, id, {
    requiredActionOffer: {
      cardId,
      offerId: "offer-plan",
      actions: [],
      chain: {
        parts: [
          { id: "page", title: "Show the reset date", goal: "It shows.", needs: [] },
        ] as PlanPart[],
        stepNeeds: {},
      },
    },
  });
  // The supervisor reads the open cards once, as it starts, so this later one joins what it holds.
  const { cards } = supervisor.cards as unknown as { cards: Map<string, Card> };
  const plan: Card = {
    id: cardId,
    taskId: id,
    author: "crewmate",
    priority: 30,
    title: "Plan: the meter",
    meta: "crewmate",
    body: "<p>The plan.</p>",
    actions: [{ id: "build", label: "Approve and build", builds: true }],
    status: "ready",
    createdAt: Date.now(),
  };
  cardStore.upsert(plan);
  cards.set(cardId, plan);
  const read = () => supervisor.cardActions.buildMenus.waits(cardId, "build", HOME);
  // The line's first answer is news, which the task list tells and then the stack; the reads after it find the same line.
  read();
  for (let told = 0; told < 3; told++) await settled();
  vi.setSystemTime(Date.now() + 2 * RESOURCE_REFRESH_MS);
  const before = orders;
  await measure("build menu's waits", async () => {
    const said = read();
    payload(said);
    await settled();
    if (!said.ok) throw new Error("The seeded plan's approval opens no menu");
    return said.computers.length;
  });
  expect(orders, "the read asked the line once").toBe(before + 1);
  expect(line.waitingNow(computerId), "the order behind the read was answered").toBe(1);
}
