import {
  BATCH_CHECK,
  type BatchSendBackFact,
  batchKindOf,
  waitingUntilSaid,
} from "@shared/batches";
import { checksLead } from "@shared/checkListWords";
import { CHECK_ROWS, checkKinds, shortCheckNames } from "@shared/checkNames";
import type { FactDotState } from "@shared/factDot";
import { FACT_GAP } from "@shared/factGap";
import { type SaidSentence, saidMark } from "@shared/i18n/said";
import { BATCH_CHECK_SAID } from "@shared/vocabulary";
import type { TaskDelivery } from "../storage/taskRecords";
import { escapeCardText } from "./cardText";

/**
 * The Batch check state (INF-3208): the change's place in its batch at the
 * version on offer. Its state word stands on the status line; a batch that
 * failed or is held says its own words under the line, wrapped whole,
 * followed by the link to the batch's pull request. Any other state keeps
 * the words on rest and links its word to that pull request. Undefined when
 * the reading of the version on offer carries no batch check.
 */
export function batchCheck(delivery: TaskDelivery):
  | {
      dot: FactDotState;
      value: string;
      rest?: string | SaidSentence;
      why?: string;
      history?: string;
    }
  | undefined {
  const reading = delivery.checks;
  if (!reading || (delivery.headSha && reading.headSha !== delivery.headSha)) return undefined;
  const kept = delivery.queueStatus?.head === reading.headSha ? delivery.queueStatus : undefined;
  const history = kept?.sentBack?.length ? sentBackHistory(kept.sentBack) : undefined;
  const item = reading.items.find((check) => check.name === BATCH_CHECK);
  // A version not in line yet, of a change sent back before (INF-5097): how
  // often it went back stands on the line, its reasons under it.
  if (!item)
    return history && kept?.sentBack
      ? { dot: "warn", value: saidMark(BATCH_CHECK_SAID.sentBack(kept.sentBack.length)), history }
      : undefined;
  const kind = kept?.kind ?? batchKindOf(item.state);
  const dot =
    kind === "passed"
      ? "ok"
      : kind === "failed"
        ? "failed"
        : kind === "paused"
          ? "warn"
          : kind === "in-batch"
            ? "running"
            : "idle";
  const word = saidMark(BATCH_CHECK_SAID.states[kind]);
  const run = kept?.link && /^https:\/\//.test(kept.link) ? escapeCardText(kept.link) : undefined;
  if (kept?.words && (kind === "paused" || kind === "failed")) {
    const link = run ? ` <a href="${run}">${saidMark(BATCH_CHECK_SAID.run)}</a>` : "";
    // The served words name every check for the crew; a person reads the one that failed.
    const named = kept.checks;
    const words = named ? saidMark(checksLead(named)) : escapeCardText(kept.words);
    return {
      dot,
      value: word,
      ...(named && "whole" in named && named.whole !== named.check ? { rest: named.whole } : {}),
      why: `${words}${link}`,
      ...(history ? { history } : {}),
    };
  }
  // The kept words are served text; a person reads the next batch's time in their own form.
  const rest: SaidSentence | string | undefined =
    kept?.startsAt !== undefined ? [waitingUntilSaid(kept.startsAt)] : kept?.words;
  return {
    dot,
    value: run ? `<a href="${run}">${word}</a>` : word,
    ...(rest ? { rest } : {}),
    ...(history ? { history } : {}),
  };
}

/**
 * Every send-back of the change under the status line (INF-5097): how many
 * in the open, and in its details each one's batch, reason and the batch
 * checks that never ran there, oldest first.
 */
function sentBackHistory(entries: readonly BatchSendBackFact[]): string {
  const items = entries.map((entry) => {
    const link = entry.link && /^https:\/\//.test(entry.link) ? escapeCardText(entry.link) : "";
    const change = entry.change
      ? link
        ? `<a href="${link}">${escapeCardText(entry.change)}</a>: `
        : `${escapeCardText(entry.change)}: `
      : "";
    const cut = entry.notRun?.filter((name) => !entry.skipped?.includes(name));
    const never = !cut
      ? ` ${saidMark(BATCH_CHECK_SAID.neverRanUnknown)}`
      : neverRanThere(cut, `never-ran-${entry.at}`);
    return `<li>${change}${escapeCardText(entry.reason)}${never}</li>`;
  });
  // The same identity in every reading, unlike a failed check's row: another
  // send-back joins the reasons a person has open and replaces none of them.
  return `<details class="inf-foot-why" data-history="batch" data-inf-disclosure="batch-history">${saidMark(BATCH_CHECK_SAID.sentBackSummary(entries.length), "summary")}<ul>${items.join("")}</ul></details>`;
}

/**
 * The batch's checks that never ran on a sent-back version: a few on the line itself where their
 * short names are whole, and otherwise a count that opens to their kinds, and a kind to its whole
 * names, so no reader meets a wall of names and the keyboard reaches each whole one. `identity`
 * is this send-back's in every reading: a refresh of the strip keeps an opened fold open by it.
 */
function neverRanThere(names: readonly string[], identity: string): string {
  if (names.length === 0) return "";
  const short = shortCheckNames(names);
  if (names.length <= CHECK_ROWS && names.every((name) => short.get(name) === name))
    return ` ${saidMark(BATCH_CHECK_SAID.neverRan(names))}`;
  const kinds = checkKinds(names, short).map(({ kind, members }) => {
    const many = members.length > 1 ? `${FACT_GAP}${members.length}` : "";
    const row = `${escapeCardText(kind)}${many}`;
    if (members.every(({ name }) => name === kind)) return `<li>${row}</li>`;
    const whole = members.map(({ name }) => `<li>${escapeCardText(name)}</li>`).join("");
    const own = escapeCardText(`${identity}-${kind}`);
    return `<li><details data-inf-disclosure="${own}"><summary>${row}</summary><ul>${whole}</ul></details></li>`;
  });
  return `<details data-never-ran data-inf-disclosure="${identity}">${saidMark(BATCH_CHECK_SAID.neverRanCount(names.length), "summary")}<ul>${kinds.join("")}</ul></details>`;
}
