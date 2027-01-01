import { setFlagsFromString } from "node:v8";
import { afterEach } from "vitest";
import { TEST_PROCESS_MEMORY_BYTES } from "../../scripts/job-cores";
import { holdFileToShare } from "./fileMemoryShare";
import { freeSpentMemory } from "./spentMemory";

// Set before a test loads TypeScript: V8 otherwise sometimes makes its parser's lists in old space, where each
// keeps its whole spent tree until a full collection (docs/test-cohorts/file-memory-share.md).
setFlagsFromString("--no-allocation-site-pretenuring");
holdFileToShare(TEST_PROCESS_MEMORY_BYTES);
// Vitest runs hooks last registered first, so this one, of the first setup file, runs once the
// file's own have let the test go.
afterEach(freeSpentMemory);
