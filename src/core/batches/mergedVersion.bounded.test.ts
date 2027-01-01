import type { BatchChange, BatchRecord } from "@shared/batches";
import { expect, it } from "vitest";
import { id, REPO, setup } from "../../../tests/helpers/batchesHarness";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";

// Intent: outside issue #2971 and its task: "when the merged version is one in open.earlier, settle
// the changes it carried, put the others back in line with their approvals and end the batch";
// "never put waiting changes on a pull request that merged". As three rules, whichever version of
// its branch the host merged:
// 1. the batch is kept as merged with exactly the changes the merged version carried, and each of
//    them whose task is open, or that a version kept on the record carried, has its receipt, at
//    the version of it that merged, and nothing else has one;
// 2. every other change whose approval stands is in line or in the next batch, once;
// 3. that batch ends, and nothing goes on its branch after the merge.
// Bounded check on the real batches over the stand-in host: a batch of one to three changes and
// every sequence of up to two steps, each a member leaving, a member approved at a newer version or a new
// approval; the host merging any version the branch showed, once the app stands at the last one or
// while it combines it; from a record with each version's commits or without; with a restart or not.

type Step = { kind: "leaves" | "newer" | "joins"; task: string };
type Home = ReturnType<typeof setup>;

const TASKS = ["alpha", "bravo", "charlie"];

/**
 * The first `size` changes and what happens to them. A change that joins waits in line until every
 * member of the batch left, so only the smallest batch has it on a later version of the same pull
 * request, which the merged version then lacked.
 */
function sequences(size: number): { tasks: string[]; steps: Step[] }[] {
  const tasks = TASKS.slice(0, size);
  const each: Step[] = [
    ...tasks.map((task): Step => ({ kind: "leaves", task })),
    ...tasks.map((task): Step => ({ kind: "newer", task })),
    { kind: "joins", task: "delta" },
  ];
  const pairs = each.flatMap((first) =>
    each.filter((second) => second.task !== first.task).map((second) => [first, second]),
  );
  return [[], ...each.map((step) => [step]), ...pairs].map((steps) => ({ tasks, steps }));
}

/** One title for each version of a change, so the host's commits name the version they carry. */
const change = (taskId: string, version = 1): BatchChange => ({
  taskId,
  branch: `inf/${taskId}`,
  head: id(`${taskId} v${version}`),
  title: `fix(${taskId}): version ${version}`,
  body: `- ${taskId}.`,
  at: 1000,
});

const named = ({ taskId, head }: Pick<BatchChange, "taskId" | "head">) =>
  `${taskId} ${[1, 2].find((version) => id(`${taskId} v${version}`) === head)}`;

const act = async (home: Home, step: Step): Promise<void> => {
  if (step.kind === "newer") return home.approve(change(step.task, 2));
  if (step.kind === "joins") return home.approve(change(step.task));
  home.approvals.delete(step.task);
  home.closedTasks.add(step.task);
  await home.batches.withdraw(REPO, step.task);
};

/** What the pushed version carries, from the commits on the host's branch. */
const carriedAt = (home: Home, head: string): string[] =>
  (home.host.carried.get(head) ?? []).map((commit) =>
    commit.title.replace(/^fix\((.*)\): version (\d)$/, "$1 $2"),
  );

/** The host merges `at`, one version its branch showed, whatever that branch shows now. */
function merges(home: Home, branch: string, at: string): void {
  const now = home.host.branches.get(branch) as string;
  home.host.branches.set(branch, at);
  home.host.land(31, "rebase");
  home.host.branches.set(branch, now);
}

type Case = {
  tasks: string[];
  steps: Step[];
  merged: number | "while combining";
  bare: boolean;
  restart: boolean;
};

async function broken(at: Case): Promise<string[] | "no such version"> {
  const home = setup();
  for (const task of at.tasks) home.approve(change(task));
  await home.pass();
  await home.pass();
  const { branch } = home.open();
  let during: string | undefined;
  for (const [index, step] of at.steps.entries()) {
    if (at.merged === "while combining" && index === at.steps.length - 1)
      home.whileCombining(() => {
        during = home.host.branches.get(branch) as string;
        merges(home, branch, during);
      });
    await act(home, step);
    if (during === undefined) await home.pass();
  }
  const versions = home.heard.pushes.filter((push) => push.branch === branch);
  const merged = at.merged === "while combining" ? during : versions[at.merged as number]?.head;
  if (merged === undefined) return "no such version";
  // Every member left with nothing in line: the app closed it, and no host merges a closed one.
  if (at.merged !== "while combining" && home.host.pulls.get(31)?.state !== "open")
    return "no such version";
  if (at.merged !== "while combining") merges(home, branch, merged);
  if (at.bare) {
    const record: BatchRecord = structuredClone(home.record());
    if (record.open) delete record.open.earlierCommits;
    home.repos.recordBatch(REPO, record);
  }
  const pushes = during === undefined ? versions.length : pushedBefore(home, branch, during);
  if (at.restart) await home.restart();
  for (let pass = 0; pass < 4; pass++) await home.pass();

  const record = home.record();
  const want = carriedAt(home, merged).sort();
  const standing = [...home.approvals].map(([taskId, head]) => named({ taskId, head }));
  const waits = standing.filter((entry) => !want.includes(entry)).sort();
  const receipts = record.receipts.map(named).sort();
  const kept = (record.finished ?? [])
    .filter((batch) => batch.number === 31 && batch.outcome === "merged")
    .flatMap((batch) => batch.members.map((member) => member.taskId))
    .sort();
  const carried = want.map((entry) => entry.split(" ")[0]);
  const keeps = new Set(
    [...(record.heldCarried ?? []), ...(record.shownVersions ?? [])].flatMap((version) =>
      version.members.map(named),
    ),
  );
  const receipted = want.filter(
    (entry) => !home.closedTasks.has(entry.split(" ")[0] as string) || keeps.has(entry),
  );
  const places = [...record.line, ...(record.open?.members ?? [])].map(named).sort();
  const found: string[] = [];
  if (JSON.stringify(kept) !== JSON.stringify(carried))
    found.push(`1: kept as merged with ${kept}, not ${carried}`);
  if (JSON.stringify(receipts) !== JSON.stringify(receipted))
    found.push(`1: receipts ${receipts}, not ${receipted}`);
  if (JSON.stringify(places) !== JSON.stringify(waits))
    found.push(`2: in line or in the next batch ${places}, not ${waits}`);
  if (record.open?.number === 31 || home.host.pulls.size > 2) found.push("3: the batch stays open");
  if (home.heard.pushes.filter((push) => push.branch === branch).length !== pushes)
    found.push("3: a push after the merge");
  return found;
}

/** How many versions the branch had shown once it stood at `head`. */
const pushedBefore = (home: Home, branch: string, head: string): number =>
  home.heard.pushes.filter((push) => push.branch === branch).findIndex((p) => p.head === head) + 1;

it("ends a batch at whichever version of its branch the host merged, each change in one place", async () => {
  const wrong: string[] = [];
  let tried = 0;
  const all = [1, 2, 3].flatMap(sequences);
  for (const { tasks, steps } of all)
    for (const merged of [0, 1, 2, "while combining"] as const)
      for (const bare of [false, true])
        for (const restart of [false, true]) {
          const found = await broken({ tasks, steps, merged, bare, restart });
          await freeSpentMemory();
          if (found === "no such version") continue;
          tried++;
          const name = `${tasks.length} changes; ${steps.map((step) => `${step.task} ${step.kind}`).join(", ") || "no step"}; merged ${merged}${bare ? "; no commits kept" : ""}${restart ? "; restart" : ""}`;
          wrong.push(...found.map((line) => `${name}: ${line}`));
        }
  expect(wrong).toEqual([]);
  // Every sequence reaches the host's merge of at least its first version, from both records, but
  // the four after which the app closed the pull request.
  expect(tried).toBeGreaterThanOrEqual((all.length - 4) * 4);
}, 120_000);
