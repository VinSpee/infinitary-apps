import { appendFileSync, existsSync, readFileSync } from "node:fs";
import type { DecisionOutcome } from "@shared/decisions";
import { haiku, jev } from "./answerers";
import { result } from "./calibration";
import { fixtures } from "./cases";
import type { loadSplit } from "./inputs";
import { mergeMetrics } from "./metrics";
import { agree, decisions, developmentFloor, measure, readAnswers } from "./precision";

type Data = ReturnType<typeof loadSplit>;
type Answer = ReturnType<typeof result> & { reason?: string };
type Metrics = ReturnType<typeof mergeMetrics>;
type Candidate = { model: string; wrongBefore: number; recallAfter: number };
type Selection = {
  split: string;
  hash: string;
  candidates: (Candidate & { floor: number })[];
  winner: string | null;
  thinkingCapped: boolean;
};

export function winner(candidates: Candidate[]) {
  return candidates
    .filter((c) => c.recallAfter >= 0.5)
    .toSorted((a, b) => a.wrongBefore - b.wrongBefore || b.recallAfter - a.recallAfter)[0]?.model ?? null;
}

// The separate thinking budget can run out after development. Freeze the gap
// before opening fresh data; never promote the runner-up in a missing winner's place.
export function freshCandidates<T extends { model: string }>(
  { candidates, winner, thinkingCapped }: Pick<Selection, "winner" | "thinkingCapped"> & { candidates: T[] },
) {
  if (thinkingCapped && winner === "thinking")
    throw Error("The development winner needs a complete fresh comparison");
  return candidates.filter((c) => !thinkingCapped || c.model !== "thinking");
}

// The original-example QLoRA is a development comparison, not a sixth candidate.
export function selectionPanel(models: string[], thinkingCapped: boolean) {
  const required = ["raw", "today", "varied", "cautious"];
  if (!thinkingCapped || models.includes("thinking")) required.push("thinking");
  return models.length === required.length && required.every((name) => models.includes(name));
}

function checkSelection(selection: Selection) {
  const { split, hash, candidates, thinkingCapped } = selection;
  const manifest = JSON.parse(readFileSync(`${fixtures}/e4b-manifest.json`, "utf8"));
  if (split !== "e4b-development" || hash !== manifest.hashes.development ||
      typeof thinkingCapped !== "boolean" ||
      !selectionPanel(candidates.map((c) => c.model), thinkingCapped) ||
      candidates.some((c) => !Number.isInteger(c.wrongBefore) || c.wrongBefore < 0 || c.wrongBefore > 600 ||
        !Number.isFinite(c.floor) || !Number.isFinite(c.recallAfter) ||
        !(c.floor >= 0 && c.floor <= 1 && c.recallAfter >= 0 && c.recallAfter <= 1)) ||
      selection.winner !== winner(candidates)) throw Error("Need the frozen E4B development selection");
  freshCandidates(selection);
  return selection;
}

export function select(data: Data, journals: string[], thinkingCapped = false) {
  const candidates = journals.map((file) => {
    const scores = readAnswers(data, file);
    const floor = developmentFloor(scores);
    const before = measure(scores, null).triple;
    const after = measure(scores, floor).triple;
    if (after.wrongMerges || after.recall === null) throw Error("Invalid development cutoff");
    return { model: scores.model, floor, wrongBefore: before.wrongMerges, recallAfter: after.recall };
  });
  return checkSelection({ split: data.split, hash: data.hash, candidates, winner: winner(candidates), thinkingCapped });
}

export function frozen(path?: string) {
  if (!path) throw Error("Freeze cutoffs and the winner before opening the fresh split");
  return checkSelection(JSON.parse(readFileSync(path, "utf8")));
}

// An unreadable reply is a measured failure. Retrying until it parses would inflate Haiku's answer rate.
function completed(model: string, row: Answer): row is Answer & { outcome: DecisionOutcome } {
  return row.outcome === "answered" || row.outcome === "abstained" ||
    (model === haiku && row.outcome === "failed" && row.reason === "unparsed");
}

// A fresh Jev comparison spans 12,000 paid calls. Save each completed reply, not just
// whole rounds: parallel requests can finish out of order before a service interruption.
export function referenceJournal(out: string, model: string, hash: string) {
  const file = `${out}.answers.jsonl`;
  const kept = new Map<string, Answer>();
  const key = (round: number, id: string) => `${round}:${id}`;
  function remember(entry: { model: string; hash: string; round: number; row: Answer }) {
    const { round, row } = entry;
    if (entry.model !== model || entry.hash !== hash || kept.has(key(round, row.id)))
      throw Error("Mismatched or duplicate reference answer");
    if (!completed(model, row))
      throw Error(`Incomplete ${model} reference answer for ${row.id}: ${row.reason ?? row.outcome} after ${Math.round(row.ms)} ms`);
    kept.set(key(round, row.id), row);
  }
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").trimEnd().split("\n")) remember(JSON.parse(line));
  }
  return {
    get: (round: number, id: string) => kept.get(key(round, id)),
    save(round: number, row: Answer) {
      const entry = { model, hash, round, row };
      remember(entry);
      appendFileSync(file, JSON.stringify(entry) + "\n", { mode: 0o600, flush: true });
    },
  };
}

export function referenceRun(data: Pick<Data, "examples">, answers: Answer[], model: string) {
  if (answers.length !== data.examples.length) throw Error("Incomplete reference run");
  const rows = data.examples.map((example, i) => {
    const a = answers[i]!;
    if (a.id !== example.row.id || !completed(model, a))
      throw Error(`Missing or mismatched reference answer at ${example.row.id}`);
    return result(example, a.choice, a.outcome, a.ms);
  });
  return { rows, metrics: mergeMetrics(rows) };
}

function mean(runs: Metrics[]) {
  const average = (key: keyof Metrics) => runs.some((m) => m[key] === null)
    ? null : runs.reduce((sum, m) => sum + m[key]!, 0) / runs.length;
  return {
    precision: average("precision"), recall: average("recall"), f1: average("f1"),
    dispositionAccuracy: average("dispositionAccuracy"), answerRate: average("answerRate"),
    wrongMerges: average("wrongMerges"),
  };
}

type GateScore = Pick<Metrics, "cases" | "failed" | "wrongMerges" | "dispositionAccuracy" | "f1">;

export function passes(candidate: GateScore, runs: GateScore[]) {
  const all = [candidate, ...runs];
  if (runs.length !== 10 || all.some((m) => m.cases !== 1200 || m.failed || m.f1 === null || m.dispositionAccuracy === null))
    throw Error("Need complete fresh results and ten Jev runs");
  // Summing differences keeps ten identical scores from rounding into a win.
  const beats = (key: "f1" | "dispositionAccuracy") =>
    runs.reduce((sum, m) => sum + (candidate[key]! - m[key]!), 0) > Number.EPSILON * runs.length;
  return candidate.wrongMerges === 0 && beats("f1") && beats("dispositionAccuracy");
}

export function compare(data: Data, selection: Selection, paths: string[]) {
  const [jevFile, haikuFile, ...journals] = paths;
  if (data.split !== "e4b-fresh" || data.examples.length !== 1200 || !jevFile || !haikuFile)
    throw Error("Compare on the 1,200 fresh questions only");
  const ten = JSON.parse(readFileSync(jevFile, "utf8"));
  const claude = JSON.parse(readFileSync(haikuFile, "utf8"));
  if (ten.model !== jev.model || claude.model !== haiku || ten.runs.length !== 10 ||
      [ten, claude].some((r) => r.split !== data.split || r.hash !== data.hash))
    throw Error("Use Jev and Haiku on the same fresh split");
  const runs = Array.from({length: 10}, (_, i) => {
    if (ten.runs[i].round !== i) throw Error("Missing Jev shuffle");
    return referenceRun(data, ten.runs[i].rows, ten.model);
  });
  const metrics = runs.map((r) => r.metrics);
  const remaining = new Map(freshCandidates(selection).map((c) => [c.model, c.floor]));
  const versions = journals.map((file) => {
    const scores = readAnswers(data, file);
    const floor = remaining.get(scores.model);
    if (floor === undefined) throw Error(`Duplicate or unselected version: ${scores.model}`);
    remaining.delete(scores.model);
    const report = (threshold: number | null) => {
      const choices = scores.rows.map((r) => decisions(r, threshold));
      const paired = runs.map((run) => mergeMetrics(choices.map(({ single }, i) =>
        agree(data.examples[i]!, [single, run.rows[i]!]))));
      return {
        single: mergeMetrics(choices.map((r) => r.single)),
        triple: mergeMetrics(choices.map((r) => r.triple)),
        paired: mean(paired), pairedRuns: paired,
      };
    };
    return { model: scores.model, floor, before: report(null), after: report(floor) };
  });
  if (remaining.size) throw Error(`Missing fresh results for ${[...remaining.keys()].join(", ")}`);
  const finalist = versions.find((v) => v.model === selection.winner);
  return {
    split: data.split, hash: data.hash, winner: selection.winner, thinkingCapped: selection.thinkingCapped,
    passed: !!finalist && passes(finalist.after.triple, metrics),
    jev: { runs: metrics, mean: mean(metrics) }, haiku: referenceRun(data, claude.rows, claude.model).metrics, versions,
  };
}
