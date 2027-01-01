import { type Dirent, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Whether deleting the folder `dir` could lose nothing: it holds no file at
 * any depth. A link counts as a file, and so does a folder that cannot be
 * listed, since nobody can tell what is in it. Finder's own note of how it
 * showed a folder (`.DS_Store`) does not.
 */
export function holdsNoFiles(dir: string): boolean {
  return (
    folderEntries(dir)?.every((entry) =>
      entry.isDirectory() ? holdsNoFiles(join(dir, entry.name)) : isFindersNote(entry.name),
    ) ?? false
  );
}

/** What the folder `dir` holds, or null when there is no folder there that can be listed. */
export function folderEntries(dir: string): Dirent[] | null {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
}

export function isFindersNote(name: string): boolean {
  return name === ".DS_Store";
}
