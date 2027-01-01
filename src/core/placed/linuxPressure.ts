import type { MemoryPressure } from "@shared/resources";
import { memoryMarginBytes } from "./resourceCapacity";

/**
 * The most available memory a Linux computer can have and still read as
 * short. A tenth of a large computer is many gigabytes, room enough for a run.
 */
const LINUX_SHORT_MAX_BYTES = 2 * 1024 ** 3;

/** The share of the last ten seconds in which no task could go on for want of memory, in percent, that reads as critical. */
const LINUX_STALL_CRITICAL_PERCENT = 10;

/**
 * Linux's memory level, since its kernel reports none as macOS does.
 * MemAvailable says whether the computer is short: below the margin that
 * placement and admission keep back, capped above, so a level above normal
 * never holds anything the margin would have let start beside other runs.
 * Stalls say only how bad it is: a task held at the crew's own memory ceiling
 * stalls too, on a computer with room, and a computer with no swap shows none
 * until the kernel is about to stop a program.
 */
export function linuxMemoryPressure(
  totalBytes: number,
  availableBytes: number,
  fullStallPercent?: number,
): MemoryPressure {
  const short = Math.min(memoryMarginBytes(totalBytes), LINUX_SHORT_MAX_BYTES);
  if (availableBytes >= short) return "normal";
  const stalled =
    fullStallPercent !== undefined && fullStallPercent >= LINUX_STALL_CRITICAL_PERCENT;
  return stalled || availableBytes < short / 2 ? "critical" : "warning";
}
