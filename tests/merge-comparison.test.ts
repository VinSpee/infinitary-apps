import { join } from "node:path";
import { expect, it } from "vitest";
import { haiku, jev } from "../scripts/merge-study/answerers";
import { result } from "../scripts/merge-study/calibration";
import {
  freshCandidates,
  passes,
  referenceJournal,
  referenceRun,
  selectionPanel,
  winner,
} from "../scripts/merge-study/comparison";
import { developmentHash, loadSplit } from "../scripts/merge-study/inputs";
import { agree } from "../scripts/merge-study/precision";
import { scratchDir } from "./helpers/scratchDirs";

// The one fresh comparison keeps paid replies across interruptions, even with gaps in a round.
it("restores only recorded reference answers for the same model, split, round and case", () => {
  const dir = scratchDir("merge-references-");
  const { hash, examples } = loadSplit("held-out");
  const records = examples.slice(0, 2).flatMap((example) => [
    { round: 0, row: result(example, example.row.expected, "answered", 0) },
    { round: 1, row: result(example, "unsure", "abstained", 0) },
  ]);
  for (let mask = 0; mask < 1 << records.length; mask++) {
    const path = join(dir, `${mask}.json`);
    const journal = referenceJournal(path, jev.model, hash);
    const saved = records.filter((_, i) => mask & (1 << i));
    for (const { round, row } of saved) journal.save(round, row);
    const restored = referenceJournal(path, jev.model, hash);
    for (const record of records) {
      expect(restored.get(record.round, record.row.id)).toEqual(
        saved.includes(record) ? record.row : undefined,
      );
    }
    if (saved.length) {
      expect(() => referenceJournal(path, haiku, hash)).toThrow(/Mismatched/);
      expect(() => referenceJournal(path, jev.model, developmentHash)).toThrow(/Mismatched/);
    }
  }
});

// The merge scorer counts an unparseable Haiku reply as a failed non-answer, not a chance to sample again.
it("retains an unparsed Haiku reply but not an interrupted reference call", () => {
  const dir = scratchDir("merge-unparsed-");
  const { hash, examples } = loadSplit("held-out");
  const example = examples.find((e) => e.row.expected.startsWith("merge:"))!;
  const data = { examples: [example] };
  for (const model of [haiku, jev.model]) {
    for (const reason of ["unparsed", "timeout", "provider", "rate-limited", "no-model"]) {
      const out = join(dir, `${model === haiku ? "haiku" : "jev"}-${reason}`);
      const reply = { ...result(example, "unsure", "failed", 5125), reason };
      const save = () => referenceJournal(out, model, hash).save(0, reply);
      if (model !== haiku || reason !== "unparsed") {
        expect(save).toThrow(/Incomplete/);
        expect(referenceJournal(out, model, hash).get(0, reply.id)).toBeUndefined();
        expect(() => referenceRun(data, [reply], model)).toThrow(/reference answer/);
        continue;
      }
      save();
      const restored = referenceJournal(out, model, hash).get(0, reply.id);
      expect(restored).toEqual(reply);
      expect(referenceRun(data, [restored!], model).metrics).toMatchObject({
        failed: 1,
        answerRate: 0,
        wrongMerges: 0,
        recall: 0,
        dispositionAccuracy: 0,
      });
    }
  }
});

// The E4B plan rules out a cutoff that saves fewer than half the eligible merges.
it("ranks qualifying development versions by wrong merges before recall", () => {
  const versions = (model: string) =>
    [0, 1, 16].flatMap((wrongBefore) =>
      [0, 74, 75, 84, 150].map((kept) => ({ model, wrongBefore, recallAfter: kept / 150 })),
    );
  for (const a of versions("today")) {
    for (const b of versions("cautious")) {
      const chosen = winner([a, b]);
      const eligible = [a, b].filter((v) => v.recallAfter * 150 >= 75);
      if (!eligible.length) {
        expect(chosen).toBeNull();
        continue;
      }
      const fewest = Math.min(...eligible.map((v) => v.wrongBefore));
      const best = eligible.filter((v) => v.wrongBefore === fewest);
      const highest = Math.max(...best.map((v) => v.recallAfter));
      expect(best.filter((v) => v.recallAfter === highest).map((v) => v.model)).toContain(chosen);
    }
  }
});

// The matched E4B control measures a training-method change; it cannot win a fresh comparison.
it("leaves the original-example QLoRA out of every selection panel", () => {
  const labels = ["matched", "raw", "thinking", "today", "varied", "cautious"];
  for (const capped of [false, true]) {
    const accepted = [];
    for (let mask = 0; mask < 1 << labels.length; mask++) {
      const panel = labels.filter((_, i) => mask & (1 << i));
      if (selectionPanel(panel, capped)) accepted.push(panel);
    }
    const complete = ["raw", "thinking", "today", "varied", "cautious"];
    expect(accepted).toEqual(
      capped ? [["raw", "today", "varied", "cautious"], complete] : [complete],
    );
  }
});

// The E4B plan caps thinking at 40 units. Missing that comparison cannot change the winner.
it("reserves a fresh journal for every version except a capped non-winning thinking row", () => {
  const required = ["raw", "today", "varied", "cautious"];
  const all = [...required, "thinking"];
  const candidates = all.map((model) => ({ model }));
  for (const selected of all) {
    for (const thinkingCapped of [false, true]) {
      const journals = () =>
        freshCandidates({ candidates, winner: selected, thinkingCapped }).map((c) => c.model);
      if (thinkingCapped && selected === "thinking") expect(journals).toThrow(/winner/);
      else expect(journals()).toEqual(thinkingCapped ? required : all);
    }
  }
});

// The fresh pass requires zero wrong merges and strict wins over both ten-run means.
it("rejects a wrong merge or a tie on either fresh metric", () => {
  const scores = [145, 150, 151, 155].flatMap((tp) =>
    [0, 1, 5].map((wrongMerges) => ({
      tp,
      wrongMerges,
      cases: 1200,
      failed: 0,
      dispositionAccuracy: (900 - wrongMerges + tp) / 1200,
      f1: (2 * tp) / (300 + tp + wrongMerges),
    })),
  );
  const denominator = (v: (typeof scores)[number]) => 300 + v.tp + v.wrongMerges;
  for (const a of scores)
    for (const b of scores)
      for (const n of [0, 1, 5, 9, 10]) {
        const runs = Array.from({ length: 10 }, (_, i) => (i < n ? a : b));
        for (const c of scores) {
          // Compare integer counts and cross-multiply the fractions to preserve exact ties.
          const accuracy =
            10 * c.tp > n * (a.tp - a.wrongMerges) + (10 - n) * (b.tp - b.wrongMerges);
          const f1 =
            10 * c.tp * denominator(a) * denominator(b) >
            denominator(c) * (n * a.tp * denominator(b) + (10 - n) * b.tp * denominator(a));
          expect(passes(c, runs)).toBe(c.wrongMerges === 0 && accuracy && f1);
        }
      }
});

// The E4B–Jev comparison requires two answered votes naming exactly one authority.
it("counts a paired merge only under the same authority without abstention", () => {
  const example = loadSplit("held-out").examples.find(
    ({ row, readings }) =>
      row.input.directions.length > 1 &&
      row.expected.startsWith("merge:") &&
      Object.values(readings).every((reading) => reading === "none"),
  );
  if (!example) throw Error("Missing multi-direction control");
  const votes = example.row.input.directions.map((d) =>
    result(example, `merge:d:${d.id}`, "answered", 0),
  );
  votes.push(result(example, "unsure", "abstained", 0), result(example, "none", "answered", 0));
  for (const a of votes)
    for (const b of votes) {
      const same = a === b && a.outcome === "answered";
      expect(agree(example, [a, b]).choice).toBe(same ? a.choice : "unsure");
      expect(agree(example, [a, b]).outcome).toBe(same ? "answered" : "abstained");
    }
});
