import * as m from "@shared/i18n/messages.generated";
import type { TaskBrowserFact } from "@shared/taskBrowser";
import { create } from "zustand";
import { sendForAnswer } from "../app/predictedCards";
import { useShellStore } from "../app/store";
import { firstMatePlace } from "../devices/viewWords";

/**
 * What a person asked of a task's browser and its computer has not answered
 * yet (primitives/predicted-changes.md, "Classing a change"): only that
 * browser can say what comes of it. The Browser view reads it, whoever asked:
 * its own buttons, a page picked in the tab strip or a card's strip that
 * opened the view.
 */
type BrowserAsks = {
  /** Open again is on its way. */
  opening: boolean;
  /** Stop, a move through the page's history or another page is on its way. */
  working: boolean;
  /** Why the last ask was not done. */
  refusal: string | null;
  /** What the browser showed there as it refused, by `shownBy`; unknown for a failure that gave no answer. */
  refusedAt?: string;
};

const NONE: BrowserAsks = { opening: false, working: false, refusal: null };

/** The address a browser is on, or its state while it has none: what a refusal belongs to. */
const shownBy = (fact: TaskBrowserFact): string => (fact.state === "open" ? fact.url : fact.state);

const useAsks = create<{ tasks: Readonly<Record<string, BrowserAsks>> }>(() => ({ tasks: {} }));

const note = (taskId: string, what: Partial<BrowserAsks>) =>
  useAsks.setState(({ tasks }) => ({
    tasks: { ...tasks, [taskId]: { ...(tasks[taskId] ?? NONE), ...what } },
  }));

/** The newest ask of each kind in each browser: an older one's answer ends nothing. */
const newest = new Map<string, number>();
let asked = 0;

export const useBrowserAsks = (taskId: string): BrowserAsks =>
  useAsks((s) => s.tasks[taskId] ?? NONE);

export const sayBrowserRefusal = (taskId: string, refusal: string | null): void =>
  note(taskId, { refusal, refusedAt: undefined });

/**
 * Drops a refusal once the browser shows something else. The window hears of a
 * page's move later than of an answer sent after it, so the news of the very
 * page that was refused can come after the refusal, which then stays.
 */
export function browserShows(taskId: string, fact: TaskBrowserFact): void {
  const asks = useAsks.getState().tasks[taskId];
  if (asks?.refusal && asks.refusedAt !== shownBy(fact)) sayBrowserRefusal(taskId, null);
}

const browserThere = async (taskId: string): Promise<TaskBrowserFact | undefined> =>
  (await window.infinitary.tasks.detail(taskId).catch(() => null))?.browser;

/** For a failure that gave no reason. */
const failedWords = (what: "opening" | "working") =>
  what === "opening"
    ? m.cardBrowserOpenFailed({ place: firstMatePlace(useShellStore.getState().thisMac).This })
    : m.projectFilesApplyFailed();

export async function askBrowser(
  taskId: string,
  what: "opening" | "working",
  send: () => Promise<{ ok: true } | { ok: false; text: string }>,
): Promise<void> {
  const ask = ++asked;
  const key = `${what} ${taskId}`;
  newest.set(key, ask);
  note(taskId, { [what]: true, refusal: null, refusedAt: undefined });
  let refusal: string | null = null;
  let refusedAt: string | undefined;
  try {
    const answer = await sendForAnswer(send);
    if (!answer.ok) {
      const there = await browserThere(taskId);
      // A browser that stopped refuses every press but Open again, and the view says why it stopped.
      if (what === "opening" || there?.state !== "stopped") {
        refusal = answer.text;
        refusedAt = there && shownBy(there);
      }
    }
  } catch (error) {
    refusal = (error instanceof Error && error.message) || failedWords(what);
  }
  if (newest.get(key) !== ask) return;
  newest.delete(key);
  note(taskId, { [what]: false, ...(refusal === null ? {} : { refusal, refusedAt }) });
}
