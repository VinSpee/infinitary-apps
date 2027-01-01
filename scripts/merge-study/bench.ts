import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { parseArgs } from "node:util";
import { claudeScorer, haiku, jev, localEndpoint, scoreJev, scoreLocal } from "./answerers";
import { apply, calibrate, type Calibration, type Prediction, type result, summarize } from "./calibration";
import { developmentHash, e4bExport, loadSplit, prompt, render, type Example } from "./inputs";
import { results } from "./results";
import { compare, frozen, referenceJournal, select } from "./comparison";
import { compareControl, measure, readAnswers, developmentFloor } from "./precision";

const help = `pnpm score:merge --study report JEV FINALIST [OTHER ...] --out RESULTS.md
pnpm score:merge --study rank DEV_PREDICTIONS... --split development --cases FILE --out FILE
pnpm score:merge --study e4b-export --split training|held-out|e4b-varied|e4b-cautious|e4b-development|e4b-fresh [--cases FILE] --out FILE
pnpm score:merge --study e4b-control ORIGINAL --predictions FIRST_300 --out FILE
pnpm score:merge --study e4b-scores --split held-out|e4b-development [--cases FILE] --predictions JOURNAL --out FILE
pnpm score:merge --study e4b-select DEV_JOURNALS... --split e4b-development --cases FILE [--thinking-capped] --out SELECTION
pnpm score:merge --study e4b-compare JEV HAIKU FRESH_JOURNALS... --split e4b-fresh --cases FILE --calibration SELECTION --out FILE
pnpm score:merge --study export|ollama|scores|jev|haiku --out FILE
  --split training|development|held-out|diagnostic|private (default: held-out)
  --cases FILE       manifest-checked training/development file or local private cases
  --readings FILE    saved readings for diagnostic or private cases
  --system-one URL --model NAME   Ollama on loopback only
  --predictions FILE              local option logits for scores
  --calibration FILE              same model's development report for ollama or scores; frozen SELECTION for every e4b-fresh command
  --thinking-capped               freeze an unavailable fresh thinking row if its 40 units cannot cover it
  --concurrency N                 Jev or Haiku only (default: 4)
Jev runs ten times on the frozen split. Only export reads training data.`;

type Scores = { model: string; hash: string; rows: Prediction[] };

function align(examples: Example[], predictions: Prediction[]) {
  if (examples.length !== predictions.length) throw Error("Incomplete prediction set");
  const byId = new Map(predictions.map((r) => [r.id, r]));
  return examples.map((example) => {
    const prediction = byId.get(example.row.id);
    if (!prediction || !Number.isFinite(prediction.ms) || prediction.ms < 0)
      throw Error("Missing prediction or elapsed time");
    const keys = Object.keys(prompt(example).question.criteria);
    if (
      !prediction.failure &&
      (Object.keys(prediction.scores).length !== keys.length ||
        !keys.every((k) => Number.isFinite(prediction.scores[k])))
    )
      throw Error("Need a score per offered option");
    return { example, prediction };
  });
}

function scorePredictions(
  data: ReturnType<typeof loadSplit>,
  scores: Scores,
  development?: string,
) {
  const { split } = data;
  if (scores.hash !== data.hash || !scores.model)
    throw Error("Wrong prediction split or missing model");
  const pairs = align(data.examples, scores.rows);
  let calibration: Calibration;
  if (split === "development") {
    if (development) throw Error("Development fits calibration, not the other way round");
    calibration = calibrate(pairs);
  } else {
    if (!development) throw Error("Provide --calibration with the development report");
    const report = JSON.parse(readFileSync(development, "utf8"));
    calibration = report.calibration;
    if (
      report.split !== "development" ||
      report.hash !== developmentHash ||
      report.model !== scores.model ||
      report.metrics.wrongMerges !== 0 ||
      report.metrics.failed !== 0 ||
      report.metrics.cases !== 300 ||
      !Number.isFinite(calibration.temperature) ||
      calibration.temperature <= 0 ||
      !Number.isFinite(calibration.rejectThrough) ||
      calibration.rejectThrough < 0 ||
      calibration.rejectThrough > 1
    )
      throw Error("Need the same model's zero-wrong development calibration");
  }
  const rows = pairs.map(({ example, prediction }) => apply(example, prediction, calibration));
  return {
    model: scores.model,
    hash: scores.hash,
    split,
    calibration,
    metrics: summarize(rows),
    rows,
  };
}

async function each<T>(examples: Example[], concurrency: number, run: (e: Example) => Promise<T>) {
  const rows: T[] = [];
  let next = 0;
  // Let in-flight answers reach the journal before tearing down their client on failure.
  const workers = await Promise.allSettled(
    Array.from({ length: concurrency }, async () => {
      while (next < examples.length) {
        const i = next++;
        try {
          rows[i] = await run(examples[i]!);
        } catch (error) {
          next = examples.length;
          throw error;
        }
      }
    }),
  );
  for (const worker of workers) if (worker.status === "rejected") throw worker.reason;
  return rows;
}

export async function study(args: string[]) {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      split: { type: "string", default: "held-out" },
      cases: { type: "string" },
      readings: { type: "string" },
      "system-one": { type: "string" },
      model: { type: "string" },
      out: { type: "string" },
      predictions: { type: "string" },
      calibration: { type: "string" },
      "thinking-capped": { type: "boolean" },
      concurrency: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (v.help) return console.log(help);
  const [action] = positionals;
  const { out, split } = v;
  const n = Number(v.concurrency ?? 4);
  if (!action || !out || !Number.isInteger(n) || n < 1 || n > 16) throw Error(help);
  if (v["thinking-capped"] && action !== "e4b-select") throw Error("Declare the thinking limit during development selection only");
  if ((realpathSync(dirname(out)) + sep).startsWith(realpathSync(".") + sep) || existsSync(out))
    throw Error("Use a new output path outside the working copy");
  if (action === "report" && positionals.length >= 3) {
    const page = results(positionals[1]!, positionals[2]!, positionals.slice(3));
    writeFileSync(out, page, { flag: "wx", mode: 0o600 });
    return;
  }
  const save = (report: unknown) =>
    writeFileSync(out, JSON.stringify(report) + "\n", { flag: "wx", mode: 0o600 });
  const precision = split.startsWith("e4b-");
  const selection = split === "e4b-fresh" ? frozen(v.calibration) : undefined;
  if (precision && action !== "e4b-export" &&
      !(split === "e4b-development" && ["e4b-scores", "e4b-select"].includes(action)) &&
      !(selection && ["e4b-compare", "jev", "haiku"].includes(action)))
    throw Error("Use an E4B study command with its matching split");
  const data = loadSplit(split, v.cases, v.readings);
  const { hash, examples } = data;
  if (action === "e4b-select" && split === "e4b-development") {
    const report = select(data, positionals.slice(1), v["thinking-capped"]);
    save(report);
    return console.log(JSON.stringify(report));
  }
  if (action === "e4b-compare" && selection) {
    const report = compare(data, selection, positionals.slice(1));
    save(report);
    return console.log(JSON.stringify({winner: report.winner, passed: report.passed}));
  }
  if (action === "e4b-control" && split === "held-out" && v.predictions && positionals.length === 2) {
    const current = readAnswers(data, v.predictions, 1);
    const comparison = compareControl(current, positionals[1]!);
    save({ hash, ...comparison });
    console.log(comparison);
    if (!comparison.continueStudy) throw Error("Stop: more than three control differences");
    return;
  }
  if (action === "e4b-scores" && (split === "held-out" || split === "e4b-development") && v.predictions) {
    const scores = readAnswers(data, v.predictions);
    const before = measure(scores, null);
    const floor = split === "e4b-development" ? developmentFloor(scores) : null;
    const report = { model: scores.model, hash, split, before, floor, after: floor === null ? undefined : measure(scores, floor) };
    save(report);
    return console.log(JSON.stringify(report));
  }
  if (action === "e4b-export") {
    if ((!precision && split !== "held-out" && split !== "training") || v.readings || positionals.length !== 1)
      throw Error("Export only frozen public E4B inputs or the original control");
    const exported = e4bExport(data);
    save(exported);
    return console.log(split, exported.rows.length, hash);
  }
  if (action === "rank" && split === "development" && positionals.length > 1) {
    const ranked = positionals
      .slice(1)
      .map((file) => {
        const { model, calibration, metrics } = scorePredictions(
          data,
          JSON.parse(readFileSync(file, "utf8")),
        );
        if (metrics.wrongMerges || metrics.failed)
          throw Error(`Unsafe development score: ${model}`);
        return { model, calibration, metrics };
      })
      .sort(
        (a, b) =>
          (b.metrics.f1 ?? 0) - (a.metrics.f1 ?? 0) ||
          (b.metrics.accuracy ?? 0) - (a.metrics.accuracy ?? 0) ||
          a.model.localeCompare(b.model),
      );
    save({ hash, split, ranked });
    return console.table(ranked.map(({ model, metrics }) => ({ model, ...metrics })));
  }
  if (positionals.length !== 1) throw Error(help);
  if (action === "export") {
    save({ split, hash, rows: examples.map((e) => render(e)) });
    return console.log(split, examples.length, hash);
  }
  if (split === "training") throw Error("Never benchmark training rows");
  if (action === "jev" || action === "haiku") {
    if ((split !== "e4b-fresh" && (split !== "held-out" || v.cases)) || v.readings || v["system-one"] || v.model)
      throw Error("Remote study runs use only the public frozen split and catalog models");
    const journal = selection ? referenceJournal(out, action === "jev" ? jev.model : haiku, hash) : undefined;
    const collect = (round: number, score: (example: Example, round: number) => Promise<ReturnType<typeof result>>) =>
      each(examples, n, async (example) => {
        const prior = journal?.get(round, example.row.id);
        if (prior) return prior;
        const row = await score(example, round);
        journal?.save(round, row);
        return row;
      });
    if (action === "jev") {
      const runs = [];
      for (let round = 0; round < 10; round++) {
        const rows = await collect(round, scoreJev);
        const metrics = summarize(rows);
        console.log(round + 1, JSON.stringify(metrics));
        runs.push({ round, metrics, rows });
      }
      save({ split, hash, model: jev.model, runs });
    } else {
      const home = mkdtempSync(join(tmpdir(), "merge-haiku-"));
      try {
        const rows = await collect(0, await claudeScorer(home));
        const metrics = summarize(rows);
        console.log(JSON.stringify(metrics));
        save({ split, hash, model: haiku, metrics, rows });
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
    return;
  }
  let scores: Scores;
  if (action === "ollama" && v.model && v["system-one"]) {
    const model = v.model;
    const endpoint = localEndpoint(v["system-one"], model);
    if (split !== "development" && !v.calibration)
      throw Error("Supply development calibration before serving");
    scores = {
      model,
      hash,
      rows: await each(examples, 1, (example) => scoreLocal(example, endpoint, model)),
    };
  } else if (action === "scores" && v.predictions) {
    scores = JSON.parse(readFileSync(v.predictions, "utf8"));
  } else throw Error(help);
  const report = scorePredictions(data, scores, v.calibration);
  save(report);
  console.log(
    JSON.stringify({
      model: report.model,
      split,
      calibration: report.calibration,
      metrics: report.metrics,
    }),
  );
}
