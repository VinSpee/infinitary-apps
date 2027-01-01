import type { KnowledgeService } from "../knowledge/knowledgeService";
import type { TaskService } from "../tasks/taskService";
import type { CrewSupervisor } from "./crewSupervisor";
import { DirectionCards } from "./directionCards";

/** The home's cards that ask whether a standing direction is a yes (docs/knowledge.md), raised and withdrawn as the app's own. */
export function startHomeDirectionCards(options: {
  knowledge: Pick<KnowledgeService, "directions">;
  tasks: Pick<TaskService, "get">;
  supervisor: Pick<CrewSupervisor, "cards" | "hostOps">;
}): DirectionCards {
  const { knowledge, supervisor, tasks } = options;
  const directionCards = new DirectionCards({
    directions: knowledge.directions,
    taskOpen: (id) => ["open", "active"].includes(tasks.get(id)?.status ?? ""),
    cards: {
      open: () => supervisor.cards.snapshot(),
      past: (id) => supervisor.cards.past(id),
      raise: (card) => supervisor.cards.hostCards.raiseHostCard(card),
      withdraw: (id, reason) => supervisor.cards.hostCards.withdrawHostCard(id, reason),
    },
  });
  supervisor.hostOps.setDirectionCards(directionCards);
  return directionCards;
}
