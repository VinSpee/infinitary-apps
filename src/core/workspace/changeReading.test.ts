import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { commitWithoutParent } from "../../../tests/helpers/commitWithoutParent";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { appPathsFor } from "../paths";
import { nearestAncestor } from "./ancestry";
import { git } from "./git";
import { WorkspaceService } from "./workspaceService";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const started = vi.hoisted(() => ({ gits: 0 }));
vi.mock("./gitProcess", async (importOriginal) => {
  const real = await importOriginal<typeof import("./gitProcess")>();
  return {
    ...real,
    runGitProcess: (...asked: Parameters<typeof real.runGitProcess>) => {
      started.gits += 1;
      return real.runGitProcess(...asked);
    },
  };
});

// INF-8988's approved part 1: with no batch version under it, the change
// reading measures from where the version meets a freshly fetched default
// branch, so main's commits newer than this folder's last fetch are never
// counted as the change's own.
it("reads a version built on a newer main than the folder last fetched as the same change", async () => {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-reading-")));
  const origin = scratchDir("change-reading-origin-");
  await git(origin, ["init", "-q", "--bare", "-b", "main"]);
  const writer = scratchDir("change-reading-writer-");
  await git(writer, ["clone", "-q", origin, "."]);
  const commit = async (dir: string, files: Record<string, string>, title: string) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    await git(dir, ["add", "--all"]);
    await git(dir, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-q",
      "-m",
      title,
    ]);
    return git(dir, ["rev-parse", "HEAD"]);
  };
  const totals = "month,total\nNovember,47\n";
  await commit(writer, { "totals.csv": totals, "readme.md": "Exports\n" }, "chore: start");
  await git(writer, ["push", "-q", "origin", "main"]);

  const folder = scratchDir("change-reading-folder-");
  await git(folder, ["clone", "-q", origin, "."]);

  // The change, built on main as the folder last read it.
  await git(writer, ["switch", "-q", "-c", "inf/december"]);
  const december = { "totals.csv": `${totals}December,51\n` };
  const onOldMain = await commit(writer, december, "feat(export): add December");
  // main moves on far from the change, and the change is rebuilt on it.
  await git(writer, ["switch", "-q", "main"]);
  await commit(
    writer,
    { "readme.md": "Exports\n\nMonth totals as CSV.\n" },
    "docs: describe exports",
  );
  await git(writer, ["push", "-q", "origin", "main"]);
  await git(writer, ["switch", "-q", "-c", "inf/december-rebuilt"]);
  const onNewMain = await commit(writer, december, "feat(export): add December");
  await git(writer, ["push", "-q", "origin", "inf/december", "inf/december-rebuilt"]);
  // The folder holds both versions but has not read main since it moved.
  await git(folder, ["fetch", "-q", "origin", "inf/december", "inf/december-rebuilt"]);

  const old = await workspace.reviewChangeReading(folder, onOldMain);
  expect(old).toMatch(/^[0-9a-f]{64}$/);
  expect(await workspace.reviewChangeReading(folder, onNewMain)).toBe(old);
});

// INF-24312: a review start asked git about each of 131 recorded batch versions by itself, for the
// reading and again for the line count, and took 11 minutes on a busy computer.
it("starts about as many gits for a review's two readings among 131 recorded versions as for one", async () => {
  const workspace = new WorkspaceService(appPathsFor(scratchDir("infinitary-change-reading-")));
  const repo = await workspace.ensureDefaultRepo();
  const main = await git(repo, ["rev-parse", "HEAD"]);
  // One commit for each version, each on its own, as separate batches leave them.
  const stream = Array.from({ length: 131 }, (_, version) =>
    [
      `commit refs/heads/batch-${version}`,
      "committer Test <test@localhost> 1700000000 +0000",
      `data ${`batch ${version}`.length}`,
      `batch ${version}`,
      `from ${main}`,
      `M 100644 inline batch-${version}.txt`,
      "data 6",
      "carry\n",
    ].join("\n"),
  );
  await git(repo, ["fast-import", "--quiet"], { input: `${stream.join("\n")}\n` });
  const versions = (
    await git(repo, ["for-each-ref", "--format=%(objectname)", "refs/heads/batch-*"])
  ).split("\n");
  expect(versions).toHaveLength(131);
  const under = versions[70] as string;
  await git(repo, ["switch", "-q", "-c", "inf/december", under]);
  writeFileSync(join(repo, "totals.csv"), "month,total\nDecember,51\n");
  await git(repo, ["add", "--all"]);
  await git(repo, ["commit", "-q", "-m", "feat(export): add December"]);
  const head = await git(repo, ["rev-parse", "HEAD"]);
  const read = async (bases: string[]) => {
    started.gits = 0;
    const reading = await workspace.reviewChangeReading(repo, head, undefined, bases);
    const lines = await workspace.changeLines(repo, head, undefined, undefined, bases);
    return { reading, lines, gits: started.gits };
  };

  const one = await read([under]);
  expect(one.reading).toMatch(/^[0-9a-f]{64}$/);
  expect(one.lines).toEqual({ base: under, added: 2, deleted: 0 });
  // Read from the default branch the version's own file would count too, so the base shows in the reading.
  expect((await read([])).reading).not.toBe(one.reading);

  // Another computer built this one, so its commit is not in this clone.
  const missing = "9d41c7e2b80f5a6634de1f0b7c25a98e3f6012bd";
  const many = await read([missing, ...versions]);
  expect(many).toEqual({ ...one, gits: expect.any(Number) });
  expect(many.gits).toBeLessThanOrEqual(one.gits + 4);

  // A clone that lost one version's history still answers for the others, without asking each.
  const damaged = await read([commitWithoutParent(repo, missing), missing, ...versions]);
  expect(damaged).toEqual({ ...one, gits: expect.any(Number) });
  expect(damaged.gits).toBeLessThan(one.gits + 50);
}, 30_000);

// INF-24312: the shared project folder is a partial clone that lost commits, and git asks the remote
// for a missing one it is given by name in the middle of a read, for minutes where it is slow.
it.each([
  { remote: "lacks the lost commit", has: false, reached: true, downloads: 1 },
  { remote: "cannot be reached", has: true, reached: false, downloads: 1 },
  { remote: "still has the lost commit", has: true, reached: true, downloads: 1 },
  { remote: "is never asked", has: true, reached: true, downloads: 0 },
])(
  "keeps the other versions' answer in a partial clone whose remote $remote",
  async (at) => {
    const origin = scratchDir("lost-history-origin-");
    await git(origin, ["init", "-q", "-b", "main"]);
    await git(origin, ["config", "uploadpack.allowFilter", "true"]);
    await git(origin, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
    const by = ["-c", "user.name=Test", "-c", "user.email=test@localhost"];
    await git(origin, [...by, "commit", "-q", "--allow-empty", "-m", "chore: start"]);
    const main = await git(origin, ["rev-parse", "main"]);
    const add = async (dir: string, parent: string, title: string) =>
      git(dir, [...by, "commit-tree", `${main}^{tree}`, "-p", parent, "-m", title]);
    const versions = await Promise.all(
      Array.from({ length: 12 }, (_, version) => add(origin, main, `batch ${version}`)),
    );
    const under = versions[7] as string;
    for (const [index, version] of versions.entries())
      await git(origin, ["branch", `batch-${index}`, version]);
    const clone = scratchDir("lost-history-clone-");
    await git(clone, ["clone", "-q", "--filter=blob:none", `file://${origin}`, "."]);
    const head = await add(clone, under, "feat(export): add December");
    // Made after the clone, so the clone has the version and not the commit under it.
    const lost = at.has
      ? await add(origin, main, "batch the clone lost")
      : "9d41c7e2b80f5a6634de1f0b7c25a98e3f6012bd";
    const damaged = commitWithoutParent(clone, lost);
    if (!at.reached) await git(clone, ["remote", "set-url", "origin", `file://${origin}-gone`]);

    const log = join(scratchDir("lost-history-trace-"), "trace.json");
    vi.stubEnv("GIT_TRACE2_EVENT", log);
    if (!at.downloads) vi.stubEnv("GIT_NO_LAZY_FETCH", "1");
    try {
      expect(await nearestAncestor(clone, head, [damaged, lost, ...versions])).toBe(under);
    } finally {
      vi.unstubAllEnvs();
    }
    // Each download is a `git fetch` git starts itself: the search for the damaged version starts none.
    const downloads = readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line.includes('"event":"child_start"') && line.includes('"fetch"'));
    expect(downloads).toHaveLength(at.downloads);
  },
  15_000,
);
