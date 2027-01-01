export type Cursor = {
  day: string;
  since: string | null;
  read: Record<string, string>;
  failed?: Record<string, string>;
};
export function sinceFrom(cursor: Cursor | null, now: number, sends?: boolean): string | null;
export function readToday(cursor: Cursor | null, now: number): Record<string, string>;
export function dropAlreadyRead<T extends { batches: number[][]; acts?: Record<string, string | null> }>(
  listing: T,
  cursor: Cursor | null,
  options: { now: number; batchSize?: number },
): T & { alreadyRead: number };
export function nextCursor(
  cursor: Cursor | null,
  options: {
    now: number;
    listedMetadata: boolean;
    waiting: number;
    started: number[];
    acts?: Record<string, string | null>;
    finished: number[];
    fresh?: number[] | null;
    settled?: boolean;
  },
): Cursor;
export function finishedItems(dir: string): number[];
