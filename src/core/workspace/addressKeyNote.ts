import { addressHoldsKey } from "@shared/addressKey";
import { type AddressKeyFound, addressKeyNote } from "@shared/addressKeyNote";
import { forgeOf, forgePlace, withoutSignIn } from "@shared/forge";
import type { ReleaseTrackingRecord } from "@shared/releaseTracking";
import { reachedAt } from "../releaseTracking";
import {
  addressKeysToTell,
  projectAddedBefore,
  saveAddressKeysToTell,
} from "../storage/addressKeysToTell";
import type { AppDatabase } from "../storage/db";
import { git } from "./git";

/**
 * Tells the person to replace a key an earlier version saved with a project's
 * address (docs/saved-data/project-addresses.md, "Telling the person"). The
 * clean-up names the projects it took one out of. The first versions that
 * cleaned kept no such names, so a start on a profile that ran one lists the
 * projects added before it did, once, and reads each one's folder for a key.
 */

/** The first version that took the sign-in out of a saved address. */
const CLEANED_SINCE = "0.8.25-alpha.310";

/** How long git may take to read one folder's settings, such as on a network disk that stopped answering. */
const FOLDER_READ_MS = 10_000;

const placeOf = (address: string | null | undefined) => forgePlace(forgeOf(address));

/**
 * Where the key in a folder's own origin address signs in, or undefined when
 * that address holds none. Rejects when the folder cannot be read.
 */
export async function folderKeyPlace(
  dir: string,
): Promise<Pick<AddressKeyFound, "place"> | undefined> {
  const read = (...args: string[]) => git(dir, args, { limitMs: FOLDER_READ_MS });
  if (!(await read("remote")).split("\n").includes("origin")) return undefined;
  const address = await read("config", "--get", "remote.origin.url");
  return addressHoldsKey(address) ? { place: placeOf(withoutSignIn(address)) } : undefined;
}

type Project = { id: string; name: string; path: string; origin?: string | null | undefined };

export class AddressKeyNote {
  constructor(
    private readonly deps: {
      db: AppDatabase;
      tracking: () => ReleaseTrackingRecord;
      projects: () => readonly Project[];
      /** `folderKeyPlace`. */
      readFolder: typeof folderKeyPlace;
      /** Shows the note and runs `record` in the transaction that saves it (`addRecordedFirstmateNote`). */
      createNote: (note: ReturnType<typeof addressKeyNote>, record: () => void) => void;
    },
  ) {}

  /**
   * Lists the folders to read, at the first start that can tell. Call it
   * before this launch is recorded: the record then still says which version
   * cleaned the addresses.
   */
  listFolders(): void {
    const { db, tracking, projects } = this.deps;
    const saved = addressKeysToTell(db);
    if (saved.folders) return;
    const at = reachedAt(tracking(), CLEANED_SINCE);
    const folders =
      at === null
        ? []
        : projects()
            .map(({ id }) => id)
            .filter((id) => projectAddedBefore(db, id, at));
    saveAddressKeysToTell(db, { ...saved, folders });
  }

  /**
   * Shows one note for every project found. What it told leaves the list with
   * the note's own save, so a failed one is tried again at the next start, as
   * is a folder that could not be read.
   */
  async tell(): Promise<void> {
    const { db, projects, readFolder, createNote } = this.deps;
    const { cleaned, folders } = addressKeysToTell(db);
    const waiting = new Set([...cleaned, ...(folders ?? [])]);
    if (waiting.size === 0) return;
    const found: AddressKeyFound[] = [];
    const unread: string[] = [];
    for (const { id, name, path, origin } of projects()) {
      if (!waiting.has(id)) continue;
      const inFolder = await readFolder(path).catch(() => null);
      if (inFolder) found.push({ project: name, place: inFolder.place, inFolder: true });
      else if (cleaned.includes(id))
        found.push({ project: name, place: placeOf(origin), inFolder: false });
      else if (inFolder === null) unread.push(id);
    }
    const settle = () =>
      saveAddressKeysToTell(db, { cleaned: [], ...(folders ? { folders: unread } : {}) });
    const [first, ...others] = found;
    if (first) createNote(addressKeyNote([first, ...others]), settle);
    else settle();
  }
}
