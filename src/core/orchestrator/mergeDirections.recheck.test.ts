import type { DecisionOutcome, DecisionState } from "@shared/decisions";
import { expect, it } from "vitest";
import { fakeCrewmate, setup } from "../../../tests/helpers/crewHarness";
import { readingsNone } from "../../../tests/helpers/mergeReadings";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ComputerCopiesSide } from "../computers/copies";
import { nativeServing } from "../decisions/decisionModel";
import type { MergeDirection } from "../decisions/mergeQuestion";
import { DecisionStore } from "../storage/decisionStore";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import { MergeDirections } from "./mergeDirections";

const HEAD = "3379ba48f52c7bb148dec39110463c4d0b280d09";

/**
 * The rule, from docs/decision-models.md ("Only one current, confirmed direction
 * from the person can permit the whole change") and INF-14302's ask: an
 * approval the app took under a standing direction stays standing after the
 * facts its answer read change only when asking again at the same version
 * names a current direction the captain confirmed; every other answer ends
 * it, and its end words name every direction added, changed or no longer
 * applying and every other fact that changed. Bounded check: every nonempty
 * set of four changes against every kind of answer, on the real
 * `MergeDirections` and ledger, with a stand-in decision model.
 */
it("keeps a direction approval through changed facts only on a confirmed direction's answer, and names each change when it ends", async () => {
  const h = setup(fakeCrewmate());
  const project = seedProject(h.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("infinitary-meter-"),
    origin: "https://github.com/octo/meter.git",
    delivery: "queue-pr",
  });
  const tests: MergeDirection = {
    id: "d-meter-tests",
    text: "In meter, a pull request that changes only tests (adds or repairs tests, never weakening, skipping or deleting one) merges on its own once all checks pass.",
    revision: 5,
    origin: "captain-turn",
    heard: { from: "turn" },
    scope: project.id,
  };
  const sweep: MergeDirection = {
    id: "d-meter-sweep",
    text: 'In meter, a fix started by the daily 2 AM backlog fix sweep merges on its own once all checks pass, "unless any risk assessment dimension is high".',
    revision: 1,
    origin: "captain-turn",
    heard: { from: "turn" },
    scope: project.id,
  };
  // Recorded from the captain's turn, but its current revision was never heard from them.
  const docs: MergeDirection = {
    id: "d-meter-docs",
    text: "In meter, a change to the docs alone merges on its own once all checks pass.",
    revision: 2,
    origin: "captain-turn",
    scope: project.id,
  };
  let directions: MergeDirection[] = [];
  let words = "";
  const answers: string[] = [];
  const states: DecisionState[] = [];
  const owner = new MergeDirections(
    {
      ...h,
      copiesOf: () =>
        ({
          fileStats: async () => [
            {
              path: "android/app/src/test/ShortcutsJourney.kt",
              status: "M",
              added: 41,
              deleted: 6,
            },
          ],
        }) as unknown as ComputerCopiesSide,
    },
    {
      ledger: new DecisionStore(h.db),
      words: () => words,
      directions: () => directions,
      models: {
        allowsUse: () => true,
        switchMark: () => 0,
        decide: async (_caller, state, questions) => {
          const readings = readingsNone(questions);
          if (readings) return readings;
          states.push(state);
          const serving = nativeServing(questions, "meter-decision-model");
          const value = answers.shift() ?? "unsure";
          if (value === "failed") return serving.fail("provider").answers;
          const outcome: DecisionOutcome = value === "unsure" ? "abstained" : "answered";
          return { merge: { value, outcome, version: serving.versions.merge ?? "" } };
        },
      },
    },
  );
  const card = {
    title: "ShortcutsJourney taps Send once its panel rests",
    body: "<p>Only the Android journey's test code changes.</p>",
  };
  const changes = ["added", "revised", "retired", "words"] as const;
  const kinds = [
    "merge:d:d-meter-tests",
    "merge:d:d-meter-sweep",
    "merge:d:d-meter-docs",
    "ask:d:d-meter-tests",
    "ask:d:d-meter-sweep",
    "none",
    "unsure",
    "failed",
  ];
  let cases = 0;
  for (let set = 1; set < 1 << changes.length; set++)
    for (const answer of kinds) {
      const made = new Set(changes.filter((_, at) => set & (1 << at)));
      const label = JSON.stringify({ made: [...made], answer });
      directions = [tests, docs];
      words = "Make the shortcuts journey's Send tap wait for the keyboard.";
      const task = seedTask(h.tasks, {
        id: `shortcuts-${cases++}`,
        title: "ShortcutsJourney's Send tap misses as the keyboard rises",
        status: "running",
        repoId: project.id,
        branch: `inf/shortcuts-send-${cases}`,
      });
      h.tasks.delivery.recordChangeEvidence(task.id, { headSha: HEAD });
      const record = () => {
        const read = h.tasks.get(task.id);
        if (!read) throw new Error(`No task: ${label}`);
        return read;
      };
      answers.push("merge:d:d-meter-tests");
      const first = await owner.offer(record(), undefined, card);
      if (first?.choice !== "merge:d:d-meter-tests") throw new Error(`No first approval: ${label}`);
      const approval = {
        cardId: "card-shortcuts",
        id: "d-meter-tests",
        revision: 5,
        words: tests.text,
        head: HEAD,
        row: first.row,
      };

      if (made.has("added")) directions = [...directions, sweep];
      if (made.has("retired")) directions = directions.filter((d) => d.id !== tests.id);
      else if (made.has("revised"))
        directions = directions.map((d) =>
          d.id === tests.id
            ? { ...d, revision: 6, text: `${d.text} Product changes stay ask-first.` }
            : d,
        );
      if (made.has("words")) words = `${words} Keep the old tap's test too.`;
      expect(owner.current(record(), undefined, HEAD), label).toBeUndefined();
      const asked = states.length;
      answers.push(answer);
      const result = await owner.recheck(record(), undefined, approval);

      expect(states.length, label).toBe(asked + 1);
      expect(String(states.at(-1)?.facts.merge_card), label).toContain(
        "Only the Android journey's test code changes.",
      );
      const permits = directions.find(
        (d) => answer === `merge:d:${d.id}` && d.origin === "captain-turn" && d.heard,
      );
      if (permits) {
        expect(result, label).toMatchObject({
          stands: { id: permits.id, revision: permits.revision, head: HEAD },
        });
        const now = owner.current(record(), undefined, HEAD);
        expect(now !== "checking" && now?.row, label).toBe(
          typeof result === "object" && "stands" in result ? result.stands.row : -1,
        );
        continue;
      }
      if (typeof result !== "object" || !("ends" in result)) throw new Error(`Kept: ${label}`);
      const named = {
        added: "direction d:d-meter-sweep was added",
        revised: "direction d:d-meter-tests changed",
        retired: "direction d:d-meter-tests no longer applies",
        words: "your words on the task changed",
      };
      for (const change of changes)
        if (change === "revised" && made.has("retired"))
          expect(result.ends, label).not.toContain(named.revised);
        else if (made.has(change)) expect(result.ends, label).toContain(named[change]);
        else expect(result.ends, label).not.toContain(named[change]);
      const asks = directions.find((d) => answer === `ask:d:${d.id}`);
      expect(result.ends, label).toContain(
        asks
          ? `read again at this version, direction d:${asks.id} leaves this merge to you`
          : answer === "none"
            ? "read again at this version, your directions no longer cover this merge"
            : "read again at this version, the decision model could not tell whether a direction covers this merge",
      );
      const now = owner.current(record(), undefined, HEAD);
      expect(now !== "checking" && now?.row !== approval.row, label).toBe(true);
    }
  expect(cases).toBe(15 * 8);
});
