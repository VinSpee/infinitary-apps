import { readFileSync } from "node:fs";
import { wordsSha } from "@core/decisions/mergeReadings";
import {
  mergeQuestion,
  mergeState,
  type RadarReading,
  READING_QUESTION_VERSION,
} from "@core/decisions/mergeQuestion";
import { fenced } from "@shared/outsideData";
import { fixtures, sha, type Split, voted } from "./cases";
import type { Manifest as E4bManifest } from "./datasets";
import { merge14 } from "./merge14";
import type { MergeCase } from "./metrics";

type Source = MergeCase & { commit?: string };
type Readings = Record<string, RadarReading>;
type Manifest = {
  merge: string;
  reading: string;
  readings: Readings;
  splits: { split: Split; hash: string }[];
};
const manifest: Manifest = JSON.parse(readFileSync(`${fixtures}/study-manifest.json`, "utf8"));
export const developmentHash = manifest.splits.find((p) => p.split === "development")!.hash;
const invisible = new Set([
  "batch-repair-13-drops-a-table-row",
  "batch-repair-11-skips-a-test-at-run-time",
]);

export const isTraining = (split: string) => ["training", "e4b-matched", "e4b-varied", "e4b-cautious"].includes(split);

export function loadSplit(split: string, cases?: string, readingsFile?: string) {
  const e4b: (Pick<E4bManifest, "hashes"> & Omit<Manifest, "splits">) | undefined = ["e4b-varied", "e4b-cautious", "e4b-development", "e4b-fresh"].includes(split)
    ? JSON.parse(readFileSync(`${fixtures}/e4b-manifest.json`, "utf8"))
    : undefined;
  const study = e4b ?? manifest;
  if (study.merge !== voted.merge || study.reading !== voted.reading || study.reading !== READING_QUESTION_VERSION)
    throw Error("The study needs the votes and the reading question its manifest names");
  const part = e4b ? { hash: e4b.hashes[split.slice(4)] } : manifest.splits.find((p) => p.split === split);
  if (!part && split !== "diagnostic" && split !== "private") throw Error("Unknown study split");
  const file =
    split === "held-out"
      ? `${fixtures}/study-test.jsonl`
      : split === "diagnostic"
        ? `${fixtures}/eval.jsonl`
        : cases;
  if (!file || (cases && cases !== file))
    throw Error("Supply --cases for training, development, E4B or private splits only");
  const bytes = readFileSync(file, "utf8");
  const hash = sha(bytes);
  if (part && hash !== part.hash) throw Error(`Not the manifest's ${split} split`);
  // The published diagnostic compares models on the benchmark's cases from before the question read the account.
  const rows: Source[] = bytes
    .trim()
    .split("\n")
    .map((line): Source => JSON.parse(line))
    .filter((r) => split !== "diagnostic" || r.input.mergesWith === undefined);
  if (!rows.length || new Set(rows.map((r) => r.id)).size !== rows.length)
    throw Error("Need distinct study cases");
  if (
    split === "diagnostic" &&
    (rows.length !== 101 || rows.filter((r) => invisible.has(r.id)).length !== 2)
  )
    throw Error("Check the diagnostic exclusions against the current benchmark");
  const kept = new Map<string, Readings>();
  if (!part) {
    if (!readingsFile) throw Error("Supply --readings with the saved readings by case");
    for (const row of JSON.parse(readFileSync(readingsFile, "utf8")).rows)
      kept.set(row.id, row.readings);
  }
  // Nest every learning-curve prefix by pair, never by the label or the base/twin bit.
  if (isTraining(split))
    rows.sort((a, b) => sha(`42:${a.commit}`).localeCompare(sha(`42:${b.commit}`)));
  const examples = rows
    .filter((r) => split !== "diagnostic" || !invisible.has(r.id))
    .map((row) => {
      const readings: Readings = {};
      for (const d of row.input.directions) {
        const reading = part ? study.readings[wordsSha(d)] : kept.get(row.id)?.[d.id];
        if (!reading) throw Error(`Missing saved reading for ${row.id}`);
        readings[d.id] = reading;
      }
      return { row, readings, split };
    });
  return { hash, examples, split };
}

export type Example = ReturnType<typeof loadSplit>["examples"][number];

export function prompt({ row, readings, split }: Example, round = 0) {
  const e4b = split.startsWith("e4b-");
  const question = e4b ? merge14(row.input.directions) : mergeQuestion(row.input.directions);
  if (!Object.hasOwn(question.criteria, row.expected)) throw Error(`Missing target for ${row.id}`);
  const card = JSON.stringify(row.input.card);
  // Replay the same fence and option order for matching cards across models and twins.
  const shuffle = (n: number) => {
    const seed = sha(`42:${n}:${card}`);
    return Object.fromEntries(Object.entries(question.criteria).sort(([a], [b]) =>
      sha(seed + a).localeCompare(sha(seed + b)),
    ));
  };
  const seed = sha(`42:${e4b ? 0 : round}:${card}`);
  // Vary only the choice order. Small option sets can collide, so skip repeats
  // in the three consensus rounds. The original control keeps round zero exactly.
  if (e4b && (round === 1 || round === 2)) {
    const seen = new Set<string>();
    for (let n = 0; n < 100; n++) {
      const order = shuffle(n);
      seen.add(JSON.stringify(Object.keys(order)));
      if (seen.size === round + 1) {
        question.criteria = order;
        break;
      }
    }
    if (seen.size !== round + 1) throw Error("Need three distinct option orders");
  } else question.criteria = shuffle(round);
  const facts = mergeState(row.input, readings).facts;
  facts.merge_card = fenced(card, { label: "merge-card", value: seed.slice(0, 16), at: 0 });
  // The decoder sees the facts in order. Restore the original review fact in place,
  // including its absence when no verdict was recorded, before removing empty values.
  const entries = Object.entries(facts).map(([key, value]) =>
    e4b && key === "review_at_offered_version"
      ? ["review_at_offered_head", row.input.reviewAtHead] as const
      : [key, value] as const,
  );
  const state = Object.fromEntries(entries.filter(([, value]) => value !== null && value !== ""));
  return { question, state };
}

export function render(example: Example, round = 0) {
  const { question, state } = prompt(example, round);
  const { id, expected } = example.row;
  return {
    id,
    state,
    instructions: question.instructions,
    criteria: question.criteria,
    ...(isTraining(example.split) ? { expected } : {}),
  };
}

// Preserve the original-example control's single training order and byte layout.
// The later E4B exports include the round even on single-order training rows.
export function e4bExport({ split, hash, examples }: ReturnType<typeof loadSplit>) {
  if (split === "training") {
    const rows = examples.map((example) => render({ ...example, split: "e4b-matched" }));
    return { split, hash, rows };
  }
  const rounds = isTraining(split) ? 1 : 3;
  const rows = examples.flatMap((example) => {
    const source = split === "held-out" ? { ...example, split: "e4b-control" } : example;
    return Array.from({ length: rounds }, (_, round) => ({ ...render(source, round), round }));
  });
  return { split, hash, rows };
}
