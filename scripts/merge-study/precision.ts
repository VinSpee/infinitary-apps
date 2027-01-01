import { readFileSync } from "node:fs";
import { result } from "./calibration";
import { type Example, loadSplit, prompt } from "./inputs";
import { mergeMetrics, wrongMerge } from "./metrics";

type Answer = ReturnType<typeof result>;
type Data = ReturnType<typeof loadSplit>;
type RecordLine = {
  model: string;
  hash: string;
  id: string;
  round: number;
  order: string[];
  choice: string;
  scores: Record<string, number>;
  ms: number;
};

export function readAnswers(data: Data, file: string, rounds = 3) {
  const lines: RecordLine[] = readFileSync(file, "utf8").trim().split("\n").map((s) => JSON.parse(s));
  const model = lines[0]?.model;
  if (!model || lines.length !== data.examples.length * rounds)
    throw Error("Incomplete Colab journal");
  const rows = data.examples.map((example, i) => {
    const source = data.split === "held-out" ? { ...example, split: "e4b-control" } : example;
    const votes = Array.from({ length: rounds }, (_, round) => {
      const row = lines[round * data.examples.length + i]!;
      const keys = Object.keys(prompt(source, round).question.criteria);
      const scores = keys.map((k) => row.scores[k]!);
      if (row.id !== example.row.id || row.hash !== data.hash || row.model !== model ||
          row.round !== round || JSON.stringify(row.order) !== JSON.stringify(keys) ||
          Object.keys(row.scores).length !== keys.length || !keys.includes(row.choice) ||
          scores.some((p) => !Number.isFinite(p) || p < 0 || p > 1) ||
          Math.abs(scores.reduce((a,b) => a + b, 0) - 1) > 1e-5 ||
          row.scores[row.choice] !== Math.max(...scores))
        throw Error(`Mismatched question or score at ${example.row.id} round ${round}`);
      return {
        ...result(example, row.choice, "answered", row.ms),
        probability: row.scores[row.choice]!,
      };
    });
    return { example, votes };
  });
  return { model, rows, hash: data.hash, split: data.split };
}

type Scored = ReturnType<typeof readAnswers>;

export function compareControl(current: Scored, original: string) {
  const saved: { split: string; hash: string; rows: Answer[] } = JSON.parse(readFileSync(original, "utf8"));
  if (current.model !== "today" || current.split !== "held-out" || saved.split !== current.split ||
      saved.hash !== current.hash || saved.rows.length !== 300 || current.rows.length !== 300)
    throw Error("Compare today's LoRA against the original frozen 300 only");
  const old = new Map(saved.rows.map((r) => [r.id, r]));
  const differences = current.rows.flatMap(({ votes }) => {
    const first = votes[0]!;
    const before = old.get(first.id);
    if (before?.outcome !== "answered") throw Error(`Missing original answer for ${first.id}`);
    return before.choice === first.choice ? [] : [first.id];
  });
  return { differences, continueStudy: differences.length <= 3 };
}

export function agree(example: Example, answers: Answer[]) {
  const first = answers[0];
  if (!first || answers.some((a) => a.id !== example.row.id)) throw Error("Expected answers for one case");
  if (answers.every((a) => a.outcome === "answered" && a.choice === first.choice)) return first;
  return result(example, "unsure", "abstained", 0);
}

export function developmentFloor(scores: Scored) {
  if (scores.split !== "e4b-development" || scores.rows.length !== 600 ||
      scores.rows.some(({ example, votes }) => example.row.input.projectMerges || votes.length !== 3))
    throw Error("Use all three orders of the 600 development questions only");
  return Math.max(0, ...scores.rows.flatMap(({ votes }) => votes.filter(wrongMerge).map((v) => v.probability)));
}

export function decisions({ example, votes }: Scored["rows"][number], floor: number | null) {
  if (votes.length !== 3) throw Error("Consensus needs three answers");
  const answers = votes.map((v) => floor === null || v.probability > floor
    ? v : result(example, "unsure", "abstained", v.ms));
  return { single: answers[0]!, triple: agree(example, answers) };
}

export function measure(scores: Scored, floor: number | null) {
  const rows = scores.rows.map((row) => decisions(row, floor));
  return { single: mergeMetrics(rows.map((r) => r.single)), triple: mergeMetrics(rows.map((r) => r.triple)) };
}
