import { factDotSvg } from "@shared/factDot";
import { englishOf, said, saidMark } from "@shared/i18n/said";
import type { TaskRecord } from "../storage/taskRecords";
import { crewFilingStateOf } from "../tasks/queueWait";
import { TaskService } from "../tasks/taskService";
import { escapeCardText } from "./cardText";

/** The work-filed rows a merge card carries (`followupNotice`): each row closes on its last span. */
export const FOLLOWUPS = /<div class="inf-followups" data-followups>[\s\S]*?<\/span><\/div><\/div>/;

type FollowupState = "hold" | "after" | "deferred" | "working" | "queued" | "backlog";
/**
 * Row order on a settle card, and each state's word and hover sentence,
 * except `deferred`, whose words are catalog messages (`followupNotice`). The
 * last three are the Tasks panel's own group words (src/shared/nowPanel.ts).
 */
const FOLLOWUP_STATES: FollowupState[] = [
  "hold",
  "after",
  "deferred",
  "working",
  "queued",
  "backlog",
];
const FOLLOWUP_WORDS: Record<
  Exclude<FollowupState, "deferred">,
  { word: string; sentence: string }
> = {
  hold: {
    word: "must close first",
    sentence:
      "This merge waits on it. Merge is refused until it closes, or until the wait is removed or your words pass it.",
  },
  after: {
    word: "starts once this merges",
    sentence: "It waits for this to merge, then starts. It does not hold this merge up.",
  },
  working: {
    word: "working",
    sentence: "A crewmate is working on it. It does not hold this merge up.",
  },
  queued: {
    word: "queued",
    sentence: "It starts by itself when nothing holds it. It does not hold this merge up.",
  },
  backlog: {
    word: "backlog",
    sentence: "It waits for your word to start. It does not hold this merge up.",
  },
};

/**
 * What a settle card must say about work the crew filed under this task's
 * name (captain, 2026-09-14; rows by FI3-430's plan): follow-ups are
 * planned work the captain never chose, and the decision to land is the
 * one moment they bear on it. Returns an HTML fragment - a micro label
 * and one row per open follow-up (key, title, one word) - or undefined
 * when there are none. The word comes from the record's links and status,
 * never the title: this merge waits on it until it closes (any wait on it,
 * as the close gate reads it: a wait the captain's words passed holds
 * nothing, so it reads free), it waits for this merge and then starts or,
 * on request, then waits for your Start, a crewmate is on it, or it is
 * queued or in the backlog by its start policy. Each row's `title`
 * attribute is the full sentence, with a crew filing's standing with the
 * first mate after it.
 */
export function followupNotice(tasks: TaskService, taskId: string): string | undefined {
  const holding = new Set(tasks.graph.holdingClose(taskId).map((blocker) => blocker.id));
  const waiting = new Set(tasks.graph.blocking(taskId).map((task) => task.id));
  const rows = tasks.graph
    .discoveredFrom(taskId)
    .filter((followUp) => !TaskService.isClosed(followUp))
    .map((followUp) => {
      // The start policy before the after state (INF-1283): a merge only
      // frees an on-request follow-up for your Start, never starts it.
      const state = holding.has(followUp.id)
        ? "hold"
        : waiting.has(followUp.id)
          ? followUp.status === "open" && followUp.startPolicy === "on-request"
            ? "deferred"
            : "after"
          : followUp.status === "active"
            ? "working"
            : followUp.startPolicy === "on-request"
              ? "backlog"
              : "queued";
      return { followUp, state: state as FollowupState };
    })
    .map((row, index) => ({ ...row, index }))
    .sort(
      (a, b) =>
        FOLLOWUP_STATES.indexOf(a.state) - FOLLOWUP_STATES.indexOf(b.state) || a.index - b.index,
    );
  if (rows.length === 0) return undefined;
  const html = rows
    .map(({ followUp, state }) => {
      // A row's title is English like the rest of its sentences; its word
      // is a fact the window words in its own language (`saidMark`).
      const words =
        state === "deferred"
          ? {
              word: saidMark(said("settleFollowupDeferred"), "span", 'class="inf-followup-word"'),
              sentence: englishOf(said("settleFollowupDeferredSentence")),
            }
          : {
              word: `<span class="inf-followup-word">${state === "hold" ? factDotSvg("warn") : ""}${FOLLOWUP_WORDS[state].word}</span>`,
              sentence: FOLLOWUP_WORDS[state].sentence,
            };
      const sentence = [words.sentence, filingSentence(tasks, followUp)].filter(Boolean).join(" ");
      return `<div class="inf-followup" data-followup="${state}" title="${escapeCardText(sentence)}"><span class="inf-followup-key">${escapeCardText(followUp.key || followUp.id)}</span><span class="inf-followup-title">${escapeCardText(followUp.title)}</span>${words.word}</div>`;
    })
    .join("");
  return `<div class="inf-followups" data-followups><div class="inf-followups-k">Filed while working on this</div>${html}</div>`;
}

/**
 * Where a crew filing stands with the first mate, as its Backlog wait
 * reads it (`crewFilingStateOf`): its verdict, or that it has none yet.
 * Undefined for a normal filing the first mate owes no reading, and for a
 * row with no filing state, such as work a crewmate is on.
 */
function filingSentence(tasks: TaskService, followUp: TaskRecord): string | undefined {
  const filing = crewFilingStateOf(followUp, tasks.crewFilingOrigin(followUp.id), () =>
    tasks.starts.stoppedByCaptain(followUp),
  );
  if (filing === "unread") return `${englishOf(said("taskQueueWaitFilingUnread"))}.`;
  const verdict = followUp.verdict?.trim();
  return filing === "yours" && verdict
    ? englishOf(said("settleFollowupFilingVerdict", { verdict }))
    : undefined;
}
