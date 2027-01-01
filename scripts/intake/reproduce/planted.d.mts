export type Probe = { name: string; command: string; hides?: boolean; fails?: boolean; works?: boolean; leaves?: boolean; on?: string[] };
export const PROBES: Probe[];
export function leftFolder(input: { out: string; os: string }): { name: string; refused: boolean; ok: boolean | null; said: string };
export function verdicts(input: {
  given: Map<number, string>;
  os: string;
  forms: string[];
  guards: "guarded" | "unchecked";
}): { name: string; refused: boolean; ok: boolean | null; said: string }[];
