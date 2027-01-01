import type { Batches } from "../../src/core/batches/batches";
import type { ConfirmedFix } from "../../src/core/batches/trial";

/**
 * `batches` told of a story only once `stories` keeps it as confirmed, as the app confirms a
 * story on its branch before its batch hears it.
 */
export function confirmedFirst(batches: Batches, stories: Map<string, ConfirmedFix>): Batches {
  const revise = batches.revise.bind(batches);
  batches.revise = (repoId, change, sameFiles) => {
    const { branch } = change;
    if (branch) stories.set(change.taskId, { ...change, branch });
    return revise(repoId, change, sameFiles);
  };
  return batches;
}
