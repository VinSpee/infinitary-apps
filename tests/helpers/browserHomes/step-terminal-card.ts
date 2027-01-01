import {
  requiredActionCard,
  requiredActionProvenance,
} from "../../../src/core/orchestrator/requiredActionCard";
import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import type { RequiredAction } from "../../../src/shared/requiredActions";
import { TERMINAL_HOME_ID } from "../../../src/shared/terminalStep";
import type { HomeRead } from "../browserFreshHome";

/** The window sends no read with arguments for this home. */
export const asked: HomeRead[] = [];

/** A step only the captain can do that runs a command on the home's own computer, its card up. */
export default function seed(userDataDir: string, { title }: { title: string }): void {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    const source = seedTask(tasks, {
      id: "source",
      title: "Add a flake input",
      status: "completed",
    });
    const action: RequiredAction = {
      id: "rebuild",
      target: "this Mac",
      title,
      consequence: "Until then this Mac keeps its old system.",
      instructions: ["Read the command, then press Return."],
      criterion: "The command exits with status 0.",
      prerequisites: [],
      completion: { kind: "terminal" },
      terminal: { command: "darwin-rebuild switch", on: [TERMINAL_HOME_ID] },
    };
    tasks.delivery.declareRequiredActions(
      source.id,
      { cardId: "card-source", offerId: "offer-1", actions: [action] },
      true,
    );
    const row = tasks.listOpen().find((record) => record.delivery?.captainAction);
    if (!row) throw new Error("The step filed no row");
    tasks.delivery.terminalComputers.set(() => [
      { id: TERMINAL_HOME_ID, name: "Mac mini", opens: true, terminals: "here" },
    ]);
    const cards = new CardStore(db);
    const shown = tasks.delivery.presentCaptainAction(row.id);
    if (!shown) throw new Error("The step opened no card");
    const provenance = requiredActionProvenance(tasks, cards);
    const card = requiredActionCard(row.id, shown, Date.now(), provenance);
    // Not now has no words in other languages yet, and the story never presses it.
    cards.upsert({ ...card, actions: card.actions.filter(({ id }) => id !== "defer") });
  } finally {
    db.close();
  }
}
