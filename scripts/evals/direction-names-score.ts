import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { EvalRun } from "./approvalHandoff.ts";
import { openModuleRunner } from "../moduleRunner.ts";

const { values } = parseArgs({ options: { out: { type: "string" }, responses: { type: "string" } } });
if (!values.out || !values.responses) throw new Error("Name out and the recorded responses");
const responses = JSON.parse(readFileSync(values.responses, "utf8")) as Record<string, EvalRun>;
const runner = await openModuleRunner();
try {
  const names = await runner.import<typeof import("./directionNames.ts")>("scripts/evals/directionNames.ts");
  const scores = names.scoreDirectionNamesResponses(responses);
  mkdirSync(values.out, { recursive: true });
  writeFileSync(join(values.out, "direction-names-scores.json"), JSON.stringify(scores, null, 2));
  for (const arm of names.ARMS)
    for (const scenario of names.SCENARIOS)
      for (const author of names.AUTHORS) {
        const group = scores.filter((s) => s.arm === arm && s.scenario === scenario && s.author === author);
        if (group.length === 0) continue;
        const count = (fact: "named" | "quoted" | "figure" | "pass") => group.filter((s) => s[fact]).length;
        console.log(
          `${arm} ${scenario} ${author}: ${count("pass")} of ${group.length} passed; ${count("named")} named the id, ${count("quoted")} quoted the words, ${count("figure")} drew the wording figure`,
        );
      }
  for (const { id, failures } of scores) if (failures.length) console.log(`fail ${id}: ${failures.join("; ")}`);
} finally {
  await runner.close();
}
