/**
 * What a first mate's autonomy edit rests on (INF-23141, part 2 of
 * INF-22659's approved plan; docs/delivery-rigor.md, "The override"), as a
 * bounded check on its own update_task over a real task record, projects
 * and knowledge collection:
 *
 *   An edit of how one task merges that leaves its merge asking the captain
 *   less than before, where the task lands, is saved only with their exact
 *   words or a direction they confirmed; every other edit needs neither; a
 *   refused one changes nothing.
 *
 * Every case up to the bound: the merge decision use on and off, the task's
 * own setting (none, on, off), its project asking first or merging on its
 * own, the edit (on, off, back to the project), the task staying or moving
 * in the same call to a project of either kind, and what the call rests on
 * (nothing, a quote, a confirmed direction, an unconfirmed one).
 */
import { expect, it, vi } from "vitest";
import { CONFIRMED } from "../../../tests/helpers/confirmedDirections";
import { freshDatabase } from "../../../tests/helpers/database";
import { fakeClockEachTest, setup, toolsOf } from "../../../tests/helpers/firstmateHarness";
import type { KnowledgeService } from "../knowledge/knowledgeService";
import { DecisionStore } from "../storage/decisionStore";
import { seedTask } from "../tasks/seedTask";

fakeClockEachTest();

const YES = "Let the harbor fixes merge on their own.";
const TYPED = `The gauge looks great. ${YES}`;
const LINE = `How this task merges was set on your words: “${YES}”`;

const KINDS = ["asks", "merges"] as const;
const ASKS = [undefined, true, false] as const;
const EDITS = ["on", "off", "project"] as const;
const LANDS = ["stays", ...KINDS] as const;
const RESTS = ["nothing", "quote", "confirmed", "unconfirmed"] as const;
type Kind = (typeof KINDS)[number];

/**
 * How freely a task merges, by its own setting and its project's: 0 waits for
 * the captain's click each time, 1 merges on a direction they confirmed, 2 on
 * its own while the merge question may still hold it, 3 asks nothing.
 */
const freedom = (own: boolean | undefined, project: Kind, useOn: boolean): number => {
  if (own !== undefined) return own ? 3 : 0;
  if (project === "merges") return useOn ? 2 : 3;
  return useOn ? 1 : 0;
};

async function harbor(useOn: boolean) {
  const db = freshDatabase();
  const h = setup({
    db,
    silent: true,
    crewKnowledge: true,
    mergeDecision: {
      models: { allowsUse: () => useOn, switchMark: () => 0, decide: vi.fn(async () => ({})) },
      ledger: new DecisionStore(db),
      words: () => "",
      directions: () => [],
    },
  });
  const project = async (name: string, kind: Kind) => {
    const { repo } = await h.repos.setup({ kind: "init", name });
    h.repos.configure(repo.id, { autonomy: kind === "merges" });
    return { repo: repo.id, key: h.tasks.projects.forRepo(repo.id)?.key ?? "" };
  };
  const from = {
    asks: await project("harbor-one", "asks"),
    merges: await project("harbor-two", "merges"),
  };
  const to = {
    asks: await project("harbor-three", "asks"),
    merges: await project("harbor-four", "merges"),
  };
  for (const id of ["confirmed", "unconfirmed"] as const)
    (h.knowledge as KnowledgeService).directions.change(
      {
        op: "add",
        id: `d-${id}`,
        scope: "everywhere",
        text: "A pull request that only fixes the harbor merges on its own once its checks pass.",
        reason: "The captain said so.",
        heard: { from: "turn" },
      },
      id === "confirmed" ? CONFIRMED : {},
    );
  await h.agent.converse(TYPED);
  const update = async (params: Record<string, unknown>): Promise<string> =>
    (await toolsOf(h.specs).get("update_task")?.execute("merging", params))?.content[0]?.text ?? "";
  return { h, from, to, update };
}

it.each([true, false])(
  "saves an edit that makes a merge ask less only on the captain's words or a direction they confirmed (merge decision use %s)",
  async (useOn) => {
    const { h, from, to, update } = await harbor(useOn);
    const wrong: string[] = [];
    let cases = 0;
    for (const own of ASKS)
      for (const project of KINDS)
        for (const edit of EDITS)
          for (const lands of LANDS)
            for (const rests of RESTS) {
              const id = `t-${++cases}`;
              const name = `${own ?? "unset"} in ${project}, ${edit}, ${lands}, on ${rests}`;
              seedTask(h.tasks, {
                id,
                title: `Fix harbor light ${cases}`,
                status: "queued",
                startPolicy: "on-request",
                repoId: from[project].repo,
                shape: { kind: "fix", ...(own === undefined ? {} : { autonomy_ask: own }) },
              });
              const state = () => {
                const now = h.tasks.get(id);
                return { repo: now?.repoId, autonomy: h.tasks.policiesOf(now)?.autonomy };
              };
              const before = state();
              const answer = await update({
                task: id,
                autonomy: edit,
                ...(lands === "stays" ? {} : { project: to[lands].key }),
                ...(rests === "quote" ? { quote: YES } : {}),
                ...(rests === "confirmed" || rests === "unconfirmed"
                  ? { direction: `d:d-${rests}` }
                  : {}),
              });

              const landed = lands === "stays" ? project : lands;
              const set = { on: true, off: false, project: undefined }[edit];
              const less = freedom(set, landed, useOn) > freedom(own, project, useOn);
              const cites = rests === "confirmed" || rests === "unconfirmed";
              // With the use on, a direction sets merging only as `on`, whatever it changes.
              const saves =
                cites && useOn
                  ? edit === "on" && rests === "confirmed"
                  : !less || rests === "quote" || rests === "confirmed";
              const after = state();
              const line = h.tasks.timeline(id).some((event) => event.text === LINE);
              if (saves) {
                const value = set ?? landed === "merges";
                if (after.autonomy?.value !== value) wrong.push(`${name}: not saved: ${answer}`);
                if (after.repo !== (lands === "stays" ? from[project] : to[lands]).repo)
                  wrong.push(`${name}: not moved: ${answer}`);
                if (line !== (less && rests === "quote")) wrong.push(`${name}: line ${line}`);
              } else {
                if (JSON.stringify(after) !== JSON.stringify(before) || line)
                  wrong.push(`${name}: saved with no yes`);
                if (!answer.startsWith("Not updated:")) wrong.push(`${name}: ${answer}`);
              }
            }
    expect(cases).toBe(216);
    expect(wrong).toEqual([]);
  },
  120_000,
);

it("asks for the words when started work goes back to its project's setting and to a repository that merges on its own", async () => {
  const { h, from, update } = await harbor(false);
  const { repo: relay } = await h.repos.setup({
    kind: "init",
    name: "harbor-relay",
    project: from.asks.key,
  });
  h.repos.configure(relay.id, { autonomy: true });
  seedTask(h.tasks, {
    id: "t-started",
    title: "Send the tide warning",
    status: "idle",
    repoId: from.asks.repo,
    sessionFile: "/tmp/t-started.jsonl",
  });
  const answer = await update({
    task: "t-started",
    autonomy: "project",
    repository: "harbor-relay",
  });
  expect(answer).toContain("Not updated:");
  expect(h.tasks.get("t-started")?.repoId).toBe(from.asks.repo);
});

// A started task's move runs after its edits are saved, and can be refused.
it("asks for the words when the task would merge on its own in the repository a refused move leaves it in", async () => {
  const { h, from, update } = await harbor(false);
  const { repo: relay } = await h.repos.setup({
    kind: "init",
    name: "harbor-relay",
    project: from.merges.key,
  });
  h.repos.configure(relay.id, { autonomy: false });
  seedTask(h.tasks, {
    id: "t-started",
    title: "Send the tide warning",
    status: "idle",
    repoId: from.merges.repo,
    sessionFile: "/tmp/t-started.jsonl",
    shape: { kind: "fix", autonomy_ask: false },
  });
  // An open part keeps a started task in its repository.
  seedTask(h.tasks, {
    id: "t-part",
    title: "Word the tide warning",
    status: "queued",
    startPolicy: "on-request",
    repoId: from.merges.repo,
    parentId: "t-started",
  });
  const move = { task: "t-started", autonomy: "project", repository: "harbor-relay" };
  const now = () => {
    const task = h.tasks.get("t-started");
    return [task?.repoId, h.tasks.policiesOf(task)?.autonomy.value];
  };
  expect(await update(move)).toContain("Not updated:");
  expect(now()).toEqual([from.merges.repo, false]);
  expect(await update({ ...move, direction: "d:d-unconfirmed" })).toContain("Not updated:");
  expect(now()).toEqual([from.merges.repo, false]);
  expect(await update({ ...move, quote: YES })).toContain("has an open part");
  expect(now()).toEqual([from.merges.repo, true]);
});

// update_task's served words: policy edits never start or restart work.
it("neither sweeps for ready work nor sparks on a policy edit that only names what it rests on", async () => {
  const { h, from, update } = await harbor(true);
  seedTask(h.tasks, {
    id: "t-gauge",
    title: "Fix the harbor gauge",
    status: "queued",
    startPolicy: "on-request",
    repoId: from.asks.repo,
  });
  const sweep = vi.spyOn(h.supervisor.intake, "graphChanged");
  const spark = vi.spyOn(h.supervisor.steer, "announceReach");
  await update({
    task: "t-gauge",
    autonomy: "on",
    quote: YES,
    from: "turn",
    reason: "They said so.",
  });
  expect(h.tasks.policiesOf(h.tasks.get("t-gauge"))?.autonomy.value).toBe(true);
  expect(sweep).not.toHaveBeenCalled();
  expect(spark).not.toHaveBeenCalled();
  await update({ task: "t-gauge", goal: "The gauge reads in meters." });
  expect(sweep).toHaveBeenCalled();
  expect(spark).toHaveBeenCalled();
});
