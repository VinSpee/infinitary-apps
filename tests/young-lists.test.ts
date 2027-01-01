import { setFlagsFromString } from "node:v8";
import { runInThisContext } from "node:vm";
import { expect, it, onTestFinished } from "vitest";
import { collect } from "./helpers/spentMemory";

// docs/test-cohorts/file-memory-share.md: V8's guess that a line's lists live long let the test chooser's parsed
// files pile up past a test file's share of memory. tests/helpers/fileMemory.ts turns it off in every unit worker.
it("starts every list among the young, however long the earlier ones from the same line lived", () => {
  setFlagsFromString("--allow-natives-syntax");
  onTestFinished(() => setFlagsFromString("--no-allow-natives-syntax"));
  const { makeList, optimize, isYoung } = runInThisContext(`({
    makeList: () => { const list = []; list.push("item"); return list; },
    optimize: (make) => {
      %PrepareFunctionForOptimization(make);
      make();
      %OptimizeFunctionOnNextCall(make);
      make();
    },
    isYoung: (value) => %InYoungGeneration(value),
  })`) as {
    makeList: () => string[];
    optimize: (make: () => string[]) => void;
    isYoung: (value: unknown) => boolean;
  };
  // V8 decides only once the young space has grown to its full size, which lists still in use make it do.
  const inUse = Array.from({ length: 2 }, () => {
    const lists = Array.from({ length: 300_000 }, makeList);
    collect({ type: "minor" });
    return lists;
  });
  optimize(makeList);
  expect(isYoung(makeList())).toBe(true);
  expect(inUse.flat()).toHaveLength(600_000);
});
