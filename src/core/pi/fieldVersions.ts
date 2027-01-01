import { createHash } from "node:crypto";
import type { TaskQueryRow } from "../tasks/taskQuery";
import { inTurns, type Parts } from "../turnParts";
import { listJson, listJsonSlice } from "./listJson";
import { parseTasksFieldPage, taskFieldBody, tasksFieldPageParts } from "./taskFieldPages";

/** Said for a later page of a field whose text up to there is no longer what earlier pages gave. */
export const fieldPagingRestart = (field: string) =>
  // i18n-exempt: served to the first mate and crew in English
  `Field ${field} changed since its earlier page was read. Read field ${field} from offset 1.`;

/** A digest of a field's text up to character `through`. */
function* fieldDigest(row: TaskQueryRow, field: string, through: number): Parts<string> {
  const value = row[field as keyof TaskQueryRow];
  const text = Array.isArray(value)
    ? yield* listJsonSlice(value, 0, through)
    : (taskFieldBody(value).text ?? "").slice(0, through);
  return createHash("sha256").update(text).digest("base64");
}

/** Said for a later page of a field whose earlier page this tool did not give, as after a restart. */
export const fieldPagingLost = (field: string) =>
  // i18n-exempt: served to the first mate and crew in English
  `This ${field} read is no longer retained. Read field ${field} from offset 1.`;

type Given = { through: number; digest: string };

/**
 * One tool's field pages, each read from the record as it stands. A later
 * page answers only while the text before it is what the earlier pages gave,
 * so pages of two versions never join; text added at the end reads on.
 */
export function fieldVersions() {
  const given = new Map<string, Given>();
  const named = new Map<string, Given>();
  const keyOf = (row: TaskQueryRow, field: string) => `${row.task_id} ${field}`;
  return {
    page: async (row: TaskQueryRow, field: string, offset: number): Promise<string> => {
      const key = keyOf(row, field);
      const before = offset === 1 ? undefined : (given.get(key) ?? named.get(key));
      if (before && (await inTurns(fieldDigest(row, field, before.through))) !== before.digest)
        return fieldPagingRestart(field);
      if (offset > 1 && !before && Object.hasOwn(row, field)) return fieldPagingLost(field);
      const text = await inTurns(tasksFieldPageParts(row, field, offset));
      const page = parseTasksFieldPage(text);
      const through = page ? page.offset - 1 + page.text.length : 0;
      if (offset === 1 || through > (given.get(key)?.through ?? 0))
        given.set(key, { through, digest: await inTurns(fieldDigest(row, field, through)) });
      return text;
    },
    /** A page of entries named an offset into this copy of its list, which a read may start at. */
    name: async (row: TaskQueryRow, field: string): Promise<void> => {
      const { length } = await inTurns(listJson(row[field as keyof TaskQueryRow] as unknown[]));
      // Short of the closing bracket, which an entry added later moves.
      const through = length - 1;
      named.set(keyOf(row, field), {
        through,
        digest: await inTurns(fieldDigest(row, field, through)),
      });
    },
  };
}
