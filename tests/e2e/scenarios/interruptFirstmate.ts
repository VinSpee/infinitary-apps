import { emoteMark } from "../../../src/core/orchestrator/emoteMarks";
import type { Scenario } from "../mockProvider";

/**
 * A first mate that hangs on one question: its first request for that
 * message is held and never answered, and the next one that serves the
 * message is answered with one line (docs/composer.md, "Interrupting your
 * first mate"). A number after the question makes it another message, which
 * hangs once of its own.
 */
export const HANGS_ONCE_WORDS = "What is left on the release branch?";
export const AFTER_HANG_LINE = "The release branch has two commits left.";
/** What the held answer would file, which an interrupted turn never does. */
export const HUNG_TASK_TITLE = "list the release commits";

export const hangsOnce: Scenario = () => {
  const hung = new Set<string>();
  return ({ isFirstmate, wantsStream, latestUserTail }) => {
    if (!isFirstmate || !wantsStream || !latestUserTail.includes(HANGS_ONCE_WORDS))
      return undefined;
    const after = latestUserTail.split(HANGS_ONCE_WORDS).at(-1) ?? "";
    const asked = /^ \d+/.exec(after)?.[0] ?? "";
    // The nod answers the message: after words alone the app asks again, and that turn's line replaces this one.
    if (hung.has(asked)) return { text: `${AFTER_HANG_LINE}\n${emoteMark("nod")}` };
    hung.add(asked);
    return {
      threadHeld: [
        {
          name: "create_task",
          args: { title: HUNG_TASK_TITLE, goal: `Complete ${HUNG_TASK_TITLE}` },
        },
      ],
    };
  };
};
