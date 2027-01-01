import { appendFileSync, writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { placedClaudeBedrockFixture } from "./bedrock";

/**
 * The stand-in creates its record, then writes to it, while the journey polls:
 * a read that threw on an unfinished line ended the poll with "Unexpected end
 * of JSON input". Hold the record at each moment of a write.
 */
test("the placed Claude stand-in's launches are read only once their line is whole", () => {
  const { launches, witness } = placedClaudeBedrockFixture("claude");
  expect(launches()).toEqual([]);
  writeFileSync(witness, "");
  expect(launches()).toEqual([]);
  appendFileSync(witness, '["AWS_PRO');
  expect(launches()).toEqual([]);
  appendFileSync(witness, 'FILE"]\n');
  expect(launches()).toEqual([["AWS_PROFILE"]]);
  appendFileSync(witness, "[");
  expect(launches()).toEqual([["AWS_PROFILE"]]);
  appendFileSync(witness, "]\n");
  expect(launches()).toEqual([["AWS_PROFILE"], []]);
});
