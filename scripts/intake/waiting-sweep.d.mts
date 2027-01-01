import type { RoundRow, TaskAnswer } from "./in-flight.mjs";
import type { Work, WorkLine } from "./outside-issue.mjs";
import type { ShippedIn } from "./public-release.mjs";
export type Sweep =
  | { reads: { file: string; command: string; rows?: string }[]; drop?: undefined; rounds?: undefined; rested?: undefined; unnamed?: undefined }
  | { reads?: undefined; drop: string[]; rounds: string[][]; rested: string[]; unnamed: string[] };
export function sweep(answers: Record<string, TaskAnswer | unknown[]>, options: { repo: string; now: number; work: Map<number, Work>; appOf?: (line: Pick<WorkLine, "commit" | "app">) => ShippedIn | null; rounds?: RoundRow[] | null; open?: { number: number; updated_at: string }[]; merges?: Map<number, string>; holding?: (commit: string) => string[] | null }): Sweep;
