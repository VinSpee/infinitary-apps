/**
 * The names `ran` holds, in order, with beats in a row told as one and those
 * before the first piece left out. The tests that hold two pieces of work apart
 * run the freeze recorder's heartbeat beside them, a 10 ms interval
 * (`docs/freeze-recorder.md`), and ask that a beat runs between the two. How
 * many run there is the computer's load, not the order: a loaded one fits more.
 */
export function beatsAsOne(ran: readonly string[]): string[] {
  return ran.filter((name, at) => name !== "beat" || (at > 0 && ran[at - 1] !== "beat"));
}
