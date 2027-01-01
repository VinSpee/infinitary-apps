import { describe, expect, it } from "vitest";
import { ForgeError } from "../../forge";
import { mayBeJob, startsOnReady } from "./readyWorkflows";

// Intent: outside issue #3747's "What a fix must hold": a merge waits for "the runs ready starts",
// and "a repository with no workflow that starts on ready merges at once". GitHub's default types
// leave `ready_for_review` out (docs.github.com, "Events that trigger workflows").

const MERGE = "3c9f2e77a2cb6b2eadadbf8c6e5a413226bdeaf9";
const REPO_PATH = "/repos/octo-labs/print-shop";
const HEAD = "8dfa51b3d36a02be894955b0a33b802474155655";
let blob = 0;

/** The project's workflow files at the pull request's version and on its default branch. */
const github = (
  version: Record<string, string>,
  main: Record<string, string> = version,
  at = MERGE,
  unread?: string,
) => {
  const contents = async (path: string) => {
    const [file, ref] = path.replace(`${REPO_PATH}/contents/`, "").split("?ref=");
    if (ref !== undefined && ref !== at)
      throw new ForgeError("not-found", "GitHub answered 404: No commit found for the ref");
    const files = ref === undefined ? main : version;
    if (file === ".github/workflows" && Object.keys(files).length > 0)
      return Object.keys(files).map((name) => ({
        type: "file",
        path: `.github/workflows/${name}`,
        sha: `blob ${++blob}`,
      }));
    const text = files[file?.replace(".github/workflows/", "") ?? ""];
    if (text === undefined) throw new ForgeError("not-found", "GitHub answered 404: Not Found");
    if (file?.endsWith(unread ?? "none")) return { encoding: "none", content: "" };
    return { encoding: "base64", content: Buffer.from(text).toString("base64") };
  };
  return startsOnReady(REPO_PATH, [MERGE, HEAD], contents);
};
const named = async (files: ReturnType<typeof github>) =>
  (await files)?.map(({ path, event }) => `${path.split("/").at(-1)} ${event}`);
const JOBS = "jobs:\n  lint:\n    runs-on: ubuntu-latest\n";

describe("which workflows marking a pull request ready starts", () => {
  it.each([
    ["on: pull_request", false],
    ["on: [push, pull_request]", false],
    ["on:\n  pull_request:", false],
    ["on:\n  pull_request:\n    branches: [main]", false],
    ["on:\n  pull_request:\n    types: [opened, synchronize]", false],
    ["on:\n  pull_request_review:\n    types: [submitted]", false],
    ["on:\n  pull_request:\n    types: ready_for_review", true],
    ["on:\n  pull_request:\n    types: [opened, synchronize, reopened, ready_for_review]", true],
    ["on:\n  pull_request:\n    types:\n      - opened\n      - ready_for_review", true],
    ['"on":\n  pull_request:\n    types: [ready_for_review]', true],
    ["on:\n  pull_request:\n    types: [ready_for_review\njobs: {", false],
  ])("%j: %s", async (on, starts) => {
    expect(await named(github({ "ci.yml": `${on}\n${JOBS}` }))).toEqual(
      starts ? ["ci.yml pull_request"] : [],
    );
  });

  it("reads pull_request from the change's version and pull_request_target from the default branch", async () => {
    const ready = (event: string) => `on:\n  ${event}:\n    types: [ready_for_review]\n${JOBS}`;
    expect(
      await named(
        github(
          { "new.yml": ready("pull_request"), "target.yaml": ready("pull_request_target") },
          { "old.yml": ready("pull_request"), "label.yaml": ready("pull_request_target") },
        ),
      ),
    ).toEqual(["new.yml pull_request", "label.yaml pull_request_target"]);
  });

  it("says what else starts each, and its checks by their names", async () => {
    const jobs = "jobs:\n  lint:\n    name: Lint (Linux)\n  test: {}\n";
    const types = (list: string) => `name: ci\non:\n  pull_request:\n    types: ${list}\n${jobs}`;
    const read = await github({
      "a.yml": types("[ready_for_review]"),
      "b.yml": types("[opened, synchronize, ready_for_review]"),
      "c.yml": types("[synchronize, ready_for_review]"),
    });
    expect(read?.map(({ onPush, onlyReady }) => ({ onPush, onlyReady }))).toEqual([
      { onPush: false, onlyReady: true },
      { onPush: true, onlyReady: false },
      { onPush: false, onlyReady: false },
    ]);
    expect(read?.[0]).toMatchObject({ name: "ci", jobs: ["Lint (Linux)", "test"] });
  });

  it("has none in a project with no workflow files, and does not know where GitHub refuses them", async () => {
    expect(await github({})).toEqual([]);
    const refused = async () => {
      throw new ForgeError("permission", "GitHub answered 403: Resource not accessible");
    };
    expect(await startsOnReady(REPO_PATH, [MERGE, HEAD], refused)).toBeUndefined();
  });

  const READY = `on:\n  pull_request:\n    types: [ready_for_review]\n${JOBS}`;

  it("reads the change's head where GitHub has no test merge of it", async () => {
    expect(await named(github({ "ci.yml": READY }, {}, HEAD))).toEqual(["ci.yml pull_request"]);
  });

  it("reads every file of a project with more than a hundred", async () => {
    const many = Object.fromEntries(
      Array.from({ length: 120 }, (_, at) => [`${1_000 + at}.yml`, `on: push\n${JOBS}`]),
    );
    expect(await named(github({ ...many, "ready.yml": READY }, {}))).toEqual([
      "ready.yml pull_request",
    ]);
  });

  it("does not know where GitHub gives a file no content", async () => {
    expect(await github({ "big.yml": READY }, {}, MERGE, "big.yml")).toBeUndefined();
  });

  it.each([
    ["lint", "lint", true],
    ["lint", "lint (ubuntu-latest, 22)", true],
    ["lint", "lint / style", true],
    ["lint", "lint-docs", false],
    ["test ${{ matrix.os }} (unit)", "test macos-15 (unit)", true],
    ["test ${{ matrix.os }} (unit)", "test macos-15 (e2e)", false],
    ["a.b", "axb", false],
  ])("job %j may report as %j: %s", (job, check, may) => {
    expect(mayBeJob(job, check)).toBe(may);
  });
});
