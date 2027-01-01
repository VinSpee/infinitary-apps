import type { Scenario } from "../mockProvider";

/**
 * Answers the computer question's signals (`src/core/placed/computerChoice.ts`)
 * for every task as a decision model reading a direction that sends its kind
 * of work to a cloud sandbox would: every place can do it, and the first
 * direction listed sends it to the sandbox where one is listed. `asked` keeps
 * each question as the app sent it. A scripted answer proves the host's side
 * only; `pnpm score:computers` scores a real model's reading.
 */
export const toCloudSandbox =
  (asked: string[]): Scenario =>
  () =>
  ({ body, isFirstmate }) => {
    if (
      isFirstmate ||
      !body.includes("Answer what the standing directions say about running this task on")
    )
      return undefined;
    asked.push(body);
    const ids = new Set(
      [...body.matchAll(/\[question ([A-Za-z0-9_-]+)\]/g)].map((match) => match[1] as string),
    );
    const sandbox = ids.has("cansandbox");
    const answer = (id: string): string => {
      if (id.startsWith("can")) return "yes";
      if (id.startsWith("dir")) return id === "dirsandbox" ? "use" : "none";
      if (id === "because") return sandbox ? "directiona" : "none";
      return "neither";
    };
    return { text: [...ids].map((id) => `${id}: ${answer(id)}`).join("\n") };
  };
