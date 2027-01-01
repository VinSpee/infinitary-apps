import { z } from "zod";
import type { AppDatabase } from "./db";
import type { SqliteStatement } from "./sqliteThread";

/**
 * Whom the person is still to be told about: the projects whose address held
 * a key, by id alone, never an address or a key
 * (docs/saved-data/project-addresses.md, "Telling the person"). The clean-up
 * adds to it in its own transaction (`savedAddresses.ts`), and the note takes
 * from it in the one that saves its card (`../workspace/addressKeyNote.ts`).
 */
const ROW = "address-keys-to-tell";

const addressKeysSchema = z.object({
  /** Projects whose saved address a clean-up took a key out of. */
  cleaned: z.array(z.string()),
  /** Projects whose folder is still to be read for one; absent until a start has listed them. */
  folders: z.array(z.string()).optional(),
});
export type AddressKeysToTell = z.infer<typeof addressKeysSchema>;

export function addressKeysToTell(db: AppDatabase): AddressKeysToTell {
  // i18n-exempt: SQL, never shown to a person
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").pluck().get(ROW);
  try {
    return addressKeysSchema.parse(JSON.parse(String(row)));
  } catch {
    return { cleaned: [] };
  }
}

/** The statement that saves it, for a caller with a transaction of its own. */
export function addressKeysStatement(next: AddressKeysToTell): SqliteStatement {
  // i18n-exempt: SQL, never shown to a person
  const sql = "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)";
  return [sql, ROW, JSON.stringify(next)];
}

export function saveAddressKeysToTell(db: AppDatabase, next: AddressKeysToTell): void {
  const [sql, ...params] = addressKeysStatement(next);
  db.prepare(sql).run(...params);
}

/** Whether a project was added before `at`. */
export function projectAddedBefore(db: AppDatabase, id: string, at: number): boolean {
  // i18n-exempt: SQL, never shown to a person
  const sql = "SELECT 1 FROM repos WHERE id = ? AND added_at < ?";
  return db.prepare(sql).pluck().get(id, at) !== undefined;
}
