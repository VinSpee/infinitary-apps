import { describe, expect, it } from "vitest";
import { linuxMemoryPressure } from "./linuxPressure";
import { memoryUsedBytes } from "./memoryUsed";
import { resourceCapacity } from "./resourceCapacity";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
/** Installed memory from a small virtual server to a large one. */
const INSTALLED_GIB = [1, 2, 4, 8, 16, 32, 64, 128, 512];
const STALLS = [undefined, 0, 9.99, 10, 100];
const RANK = { normal: 0, warning: 1, critical: 2 } as const;

/** What placement and a run beside others may still use at this much available memory. */
function roomBytes(totalBytes: number, availableBytes: number): number {
  const memory = { totalBytes, freeBytes: 0, availableBytes };
  const used = memoryUsedBytes(memory);
  const capacity = resourceCapacity({
    status: "fresh",
    ageMs: 0,
    ...(used === undefined ? {} : { memoryUsedBytes: used }),
    observation: {
      status: "sampled",
      epoch: "bd170962-0ab2-41e5-a1f7-fd7f9bb5ef56",
      sequence: 1,
      sampleMs: 250,
      cpu: { logicalCpus: 4, idleFraction: 1 },
      memory,
    },
  });
  if (!capacity) throw new Error("no capacity");
  return capacity.memoryBytes;
}

/**
 * Outside request #489: every MiB of available memory up to past the margin,
 * on each size of computer, with each stall reading, on the real rule.
 */
describe("a Linux computer's memory level (#489)", () => {
  it("is above normal only where there is no room left, never eases as memory runs out or stalls rise, and is short or not whatever the stalls", () => {
    const broken: string[] = [];
    for (const gib of INSTALLED_GIB) {
      const total = gib * GIB;
      const last = Math.min(total, Math.max(512 * MIB, total * 0.1) + 64 * MIB);
      const before = STALLS.map(() => 2);
      for (let available = 0; available <= last; available += MIB) {
        const ranks = STALLS.map((stall) => RANK[linuxMemoryPressure(total, available, stall)]);
        const at = `${gib} GiB with ${available / MIB} MiB available: ${ranks.join()}`;
        if (ranks.some((rank) => rank > 0) && roomBytes(total, available) > 0)
          broken.push(`room left, ${at}`);
        if (ranks.some((rank, index) => rank > (before[index] ?? 0)))
          broken.push(`worse with more memory, ${at}`);
        // Index 0 is a kernel that gives no stall reading.
        if (ranks.slice(2).some((rank, index) => rank < (ranks[index + 1] ?? 0)))
          broken.push(`eases as stalls rise, ${at}`);
        if (new Set(ranks.map((rank) => rank > 0)).size > 1)
          broken.push(`stalls decide whether it is short, ${at}`);
        before.splice(0, before.length, ...ranks);
      }
    }
    expect(broken.slice(0, 5)).toEqual([]);
  });

  it.each([
    [4, 512, "normal"],
    [4, 511, "warning"],
    [4, 255, "critical"],
    [16, 1639, "normal"],
    [16, 1638, "warning"],
    [128, 2048, "normal"],
    [128, 2047, "warning"],
    [128, 1023, "critical"],
  ] as const)("on %i GiB with %i MiB available is %s", (gib, mib, level) => {
    expect(linuxMemoryPressure(gib * GIB, mib * MIB)).toBe(level);
  });

  it("is critical once every task is stalled for 10 percent of the last ten seconds, where it is short", () => {
    expect(linuxMemoryPressure(4 * GIB, 511 * MIB, 9.99)).toBe("warning");
    expect(linuxMemoryPressure(4 * GIB, 511 * MIB, 10)).toBe("critical");
    expect(linuxMemoryPressure(4 * GIB, 512 * MIB, 10)).toBe("normal");
  });
});
