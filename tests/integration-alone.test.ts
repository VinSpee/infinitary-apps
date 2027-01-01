import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PROBE_FILES } from "../scripts/affected-probes.ts";
import vitestConfig from "../vitest.config";

/**
 * GitHub's hosted 16 GB Ubuntu runner lost a branch check three times where
 * tests/checks-mode.test.ts and tests/window-loads-no-core.test.ts ran beside
 * two other large files: the four and Vitest's own process filled its memory
 * and its swap. The files too large to share the machine run one at a time
 * (docs/test-cohorts/integration-files-alone.md).
 */
const projects = (vitestConfig.test?.projects ?? []).flatMap((project) =>
  typeof project === "object" && "test" in project && project.test ? [project.test] : [],
);
const named = (name: string) => {
  const project = projects.find((one) => one.name === name);
  if (!project) throw new Error(`vitest.config.ts has no project ${name}`);
  return project;
};
const alone = named("integration-alone");

describe("the integration files that run alone", () => {
  it("start one at a time, in a group no other project shares", () => {
    expect(alone.maxWorkers).toBe(1);
    const order = alone.sequence?.groupOrder;
    // Vitest starts a group once the one before it ends. Group 0 is the
    // default, which every project that names no group shares.
    expect(order).toBeGreaterThan(0);
    const beside = projects.filter((one) => (one.sequence?.groupOrder ?? 0) === order);
    expect(beside.map(({ name }) => name)).toEqual(["integration-alone"]);
  });

  it("include both files that filled the runner beside two others", () => {
    expect(alone.include).toEqual(
      expect.arrayContaining(["tests/checks-mode.test.ts", "tests/window-loads-no-core.test.ts"]),
    );
  });

  it("keep the integration cohort's isolation and setup", () => {
    const { isolate, setupFiles } = named("integration");
    expect({ isolate: alone.isolate, setupFiles: alone.setupFiles }).toEqual({
      isolate,
      setupFiles,
    });
  });

  it("leave every test file of the integration list in exactly one project", () => {
    const biome = JSON.parse(readFileSync(resolve(__dirname, "../biome.json"), "utf8")) as {
      overrides: { includes?: string[]; plugins?: string[] }[];
    };
    const listed = biome.overrides
      .find(({ plugins }) => plugins?.includes("./tests/lint/unit-cohort.grit"))
      ?.includes?.filter((glob) => /^!.*\.test\.tsx?$/.test(glob))
      .map((glob) => glob.slice(1));
    const run = ["integration", "integration-alone", "probe"].flatMap((name) => [
      ...(named(name).include ?? []),
    ]);
    expect(run.toSorted()).toEqual(listed?.toSorted());
    expect(named("probe").include).toEqual([...PROBE_FILES]);
  });
});
