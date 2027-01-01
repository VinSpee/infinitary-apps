import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { SETTLE_FACTS_OPEN } from "@shared/cards";
import type { RiskAssessment } from "@shared/risk";
import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import type { HomeRead } from "../browserFreshHome";
import { seedDelivery } from "../taskDelivery";
import notes, { asked as threads } from "./focus-recovery-stack";

const CARD_ID = "phone-merge";
const TASK_ID = "phone-merge-task";

/** The cards' threads, and what the phone's Settings pages read. */
export const asked: HomeRead[] = [...threads, ["inf:cards:thread", [CARD_ID]]];

type Input = {
  titles: string[];
  /** A crewmate's long merge card, under the notes, with its replies; none for a home of notes alone. */
  merge?: { title: string; body: string; replies: [string, string] };
};

/** The declared risk of the merge card in the captain's picture on INF-24186. */
const RISK: RiskAssessment = {
  declared: {
    blast: { level: "low", why: "One reader of one project setting." },
    behavior: { level: "medium", why: "A direction with two rules now passes more changes." },
    undo: { level: "low", why: "Reverting one commit restores the old reading." },
    evidence: { level: "medium", why: "Read from saved directions, not a live merge." },
    sensitivity: { level: "medium", why: "It decides what merges without asking." },
    novelty: { level: "medium", why: "Two rules were never read together before." },
    deps: { level: "low", why: "No package changed." },
  },
};

/** The notes the focus test stacks, over the merge card when there is one. */
export default function seed(userDataDir: string, { titles, merge }: Input): void {
  notes(userDataDir, { titles });
  if (!merge) return;
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    // An idle task with no working copy is started again at boot, which drops its card.
    const worktreeDir = join(userDataDir, "crew", TASK_ID);
    mkdirSync(worktreeDir, { recursive: true });
    seedTask(tasks, { id: TASK_ID, title: merge.title, status: "idle", worktreeDir });
    seedDelivery(tasks, TASK_ID, {
      mode: "local-only",
      ci: "green",
      ciAt: Date.now(),
      changeLabel: "inf/fix-read-a-merge-direction-that-holds-two-risk-rules-4f81",
      changeLines: {
        base: "a".repeat(40),
        head: "b".repeat(40),
        added: 2342,
        deleted: 739,
        at: Date.now(),
      },
      risk: RISK,
    });
    const cards = new CardStore(db);
    cards.upsert({
      id: CARD_ID,
      taskId: TASK_ID,
      author: "crewmate",
      meta: merge.title,
      model: "GPT-6.3 Astra",
      priority: 10,
      title: merge.title,
      body: `${merge.body}${SETTLE_FACTS_OPEN}</div>`,
      risk: RISK,
      status: "ready",
      createdAt: Date.now(),
      actions: [
        {
          id: "discard",
          label: "Discard",
          variant: "danger",
          effect: { kind: "settle", mode: "discard" },
        },
        { id: "review", label: "Review carefully", variant: "secondary" },
        {
          id: "merge",
          label: "Merge in the next batch",
          default: true,
          effect: { kind: "merge", after: "close" },
        },
      ],
    });
    cards.appendMessage({ cardId: CARD_ID, who: "captain", text: merge.replies[0] });
    cards.appendMessage({ cardId: CARD_ID, who: "crewmate", text: merge.replies[1] });
  } finally {
    db.close();
  }
}
