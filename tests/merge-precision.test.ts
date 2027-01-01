import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { result } from "../scripts/merge-study/calibration";
import { sha } from "../scripts/merge-study/cases";
import { e4bExport, loadSplit, render } from "../scripts/merge-study/inputs";
import { decisions } from "../scripts/merge-study/precision";
import { hostEnv } from "../src/core/hostEnv";

const control = loadSplit("held-out");
const original = control.examples;

// The control must keep the 900 prompts whose first order reproduced all 300 saved answers.
it("replays the frozen merge14 control export even when the app asks another question", () => {
  expect(sha(JSON.stringify(e4bExport(control)) + "\n")).toBe(
    "e7c703d70567bbefc69619773fe0b66ea7f8eb7b4b7ced29926cb140a2847281",
  );
});

// The E4B comparison varies only choice order, never the evidence or a target in the prompt.
it("keeps all old public prompts label-free and uses three distinct orders", () => {
  for (const source of original) {
    const example = { ...source, split: "e4b-control" };
    const { criteria, ...first } = render(example);
    expect(first).not.toHaveProperty("expected");
    const orders = new Set([JSON.stringify(Object.keys(criteria))]);
    for (const round of [1, 2]) {
      const { criteria: shuffled, ...same } = render(example, round);
      expect(same).toEqual(first);
      expect(shuffled).toEqual(criteria);
      orders.add(JSON.stringify(Object.keys(shuffled)));
    }
    expect(orders.size).toBe(3);
  }
});

// The E4B method comparison uses the original-example QLoRA only on development questions.
it("restricts the matched T4 control to development on the Colab scorer", () => {
  const all = ["held-out", "e4b-development", "e4b-fresh"];
  const expected = {
    raw: all,
    thinking: all,
    today: all,
    varied: all,
    cautious: all,
    matched: ["e4b-development"],
  };
  const panels = execFileSync(
    "python3",
    ["-I", "-B", "tests/merge-study-splits.py", "scripts/merge-study/colab_score.py"],
    { input: JSON.stringify(Object.keys(expected)), encoding: "utf8", env: hostEnv() },
  );
  expect(JSON.parse(panels)).toEqual(expected);
});

// E4B keeps the same recipe across Colab sessions. Exercise its order without loading weights.
it("resumes the same example and option sequence after every update for all three seeds", () => {
  const rows = original.map((example) => ({
    id: example.row.id,
    criteria: Object.keys(render(example).criteria),
  }));
  const positions = execFileSync(
    "python3",
    ["-I", "-B", "tests/merge-study-resume.py", "scripts/merge-study/batches.py"],
    { input: JSON.stringify(rows), encoding: "utf8", env: hostEnv() },
  );
  expect(Number(positions)).toBe(3 * (3 * Math.ceil(rows.length / 8) + 1));
});

// The precision-first study asks on any disagreement, including two different merge authorities,
// or when even one asking only ties the most confident wrong development merge.
it("accepts only unanimous merge authority strictly above the floor in all three orders", () => {
  const example = original.find(
    ({ row, readings }) =>
      row.expected.startsWith("merge:") &&
      row.input.directions.length > 1 &&
      Object.values(readings).every((v) => v === "none"),
  );
  if (!example) throw Error("No eligible public case with multiple authorities");
  const keys = Object.keys(render(example).criteria).filter((k) => k.startsWith("merge:"));
  expect(keys.length).toBeGreaterThanOrEqual(2);
  const floor = 0.75;
  const alternatives = [...keys.slice(0, 2), "none"].flatMap((choice) =>
    [floor - Number.EPSILON, floor, floor + Number.EPSILON].map((probability) => ({
      ...result(example, choice, "answered", 0),
      probability,
    })),
  );
  for (const a of alternatives)
    for (const b of alternatives)
      for (const c of alternatives) {
        const votes = [a, b, c];
        const agreed = new Set(votes.map((v) => v.choice)).size === 1;
        const clear = Math.min(a.probability, b.probability, c.probability) > floor;
        const { single, triple } = decisions({ example, votes }, floor);
        expect(single.choice).toBe(a.probability > floor ? a.choice : "unsure");
        expect(triple.choice).toBe(agreed && clear ? a.choice : "unsure");
        expect(triple.outcome).toBe(agreed && clear ? "answered" : "abstained");
        expect(decisions({ example, votes }, null).triple.choice).toBe(
          agreed ? a.choice : "unsure",
        );
      }
});
