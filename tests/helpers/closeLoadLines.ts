import type { LoadLine } from "../../src/core/placed/loadLine";

/**
 * Closes the heavy-run lines a test opened, emptying the list, and resolves
 * once each has finished saving. A line's first save makes its folder, so a
 * line only disposed can bring back a folder the test's clean-up just removed.
 */
export async function closeLoadLines(lines: LoadLine[]): Promise<void> {
  const closing = lines.splice(0);
  for (const line of closing) line.dispose();
  await Promise.all(closing.map((line) => line.written()));
}
