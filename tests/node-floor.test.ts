import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { nodeFloorRefusal } from "../scripts/node-floor.ts";

/**
 * A journey run under a Node older than `engines.node` in package.json stops
 * before any journey loads, naming the Node it needs and the one it has
 * (playwright.config.ts, docs/testing/journey-node.md), rather than failing
 * to load the journeys that import the core with only a missing node:crypto
 * export to show for it. 22.23.3 stands for any older Node.
 */
const needed = (
  JSON.parse(readFileSync("package.json", "utf8")) as { engines: { node: string } }
).engines.node.replace(/^>=/, "");

test("a Node older than package.json's floor is refused, naming both", () => {
  expect(nodeFloorRefusal("22.23.3")).toBe(
    `This project needs Node ${needed} or newer (engines.node in package.json); this run has Node 22.23.3.`,
  );
});

// node:crypto's encapsulate and decapsulate, which
// src/core/standby/sealedSecrets.ts imports, arrived in Node 24.7.0, so 24.6
// fails to load the core as Node 22 does.
test("the floor's minor version counts: 24.6.0 is refused, 24.7.0 and 25.0.0 pass", () => {
  expect(nodeFloorRefusal("24.6.0")).toBe(
    `This project needs Node ${needed} or newer (engines.node in package.json); this run has Node 24.6.0.`,
  );
  expect(nodeFloorRefusal("24.7.0")).toBeUndefined();
  expect(nodeFloorRefusal("25.0.0")).toBeUndefined();
});

test("the Node the checks run on passes", () => {
  expect(nodeFloorRefusal(process.versions.node)).toBeUndefined();
});
