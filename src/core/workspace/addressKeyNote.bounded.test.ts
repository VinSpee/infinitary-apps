import type { ReleaseTrackingRecord } from "@shared/releaseTracking";
import { expect, it } from "vitest";
import { ReleaseNotesService } from "../releaseNotes/startup";
import { addressKeysToTell } from "../storage/addressKeysToTell";
import { openInMemoryDatabase } from "../storage/db";
import { cleanSavedAddresses } from "../storage/savedAddresses";
import { SettingsStore } from "../storage/settingsStore";
import { AddressKeyNote } from "./addressKeyNote";
import { seedProject } from "./seedProject";

/**
 * Whom the note about saved keys names, over every order of starts
 * (docs/saved-data/project-addresses.md, "Telling the person"):
 *   1. A project is named exactly once when this version takes a key out of
 *      its saved address, or when it was added before the first version that
 *      did ran and its folder holds one; no other project is named.
 *   2. Neither the note nor what is saved for it holds any part of a sign-in.
 * Source: INF-23877's approved card. Bounded: every pair of the projects
 * below, under every history of versions, over four starts of which the first
 * may fail to save its note. The stand-ins are git's answer for a folder and
 * the card the note is saved with.
 */

const KEY = "made-up-key";
const HELD = `https://sam:${KEY}@git.example.com/bakery/site.git`;
const PLAIN = "https://git.example.com/bakery/site.git";

/** What a project's row held when this version first opened the record, and when it was added. */
const ROWS = {
  "still held a key": { origin: HELD, late: false },
  "was clean, added early": { origin: PLAIN, late: false },
  "was clean, added late": { origin: PLAIN, late: true },
};
/** What its folder answers at each start: a key, none, or no answer. */
const FOLDERS = {
  "holds a key": ["key", "key", "key", "key"],
  "holds none": ["none", "none", "none", "none"],
  "never answers": ["away", "away", "away", "away"],
  "holds a key, read at the second start": ["away", "key", "key", "key"],
  "holds none, read at the second start": ["away", "none", "none", "none"],
  "is given a key after it was read": ["none", "key", "key", "key"],
} as const;
/** The versions that ran before this one, oldest first, and whether one of them cleaned an earlier one's addresses. */
const HISTORIES = {
  "0.8.24": { ran: ["0.8.24"], cleaned: false },
  "0.8.24, 0.8.25": { ran: ["0.8.24", "0.8.25"], cleaned: true },
  "the alphas around it": {
    ran: ["0.8.25-alpha.309", "0.8.25-alpha.310", "0.8.25-alpha.311", "0.8.25"],
    cleaned: true,
  },
  "0.8.25 on a new computer": { ran: ["0.8.25"], cleaned: false },
  "a version from before the record, 0.8.25": { ran: ["0.8.25"], cleaned: true, legacy: true },
};

type Row = keyof typeof ROWS;
type Folder = keyof typeof FOLDERS;
type Project = { row: Row; folder: Folder };
const PROJECTS: Project[] = (Object.keys(ROWS) as Row[]).flatMap((row) =>
  (Object.keys(FOLDERS) as Folder[]).map((folder) => ({ row, folder })),
);

/** The first start from `from` on that can name the project, by the rule; undefined when none may. */
function namedAt({ row, folder }: Project, cleaned: boolean, from: number): number | undefined {
  if (row === "still held a key") return from;
  if (row === "was clean, added late" || !cleaned) return undefined;
  const read = FOLDERS[folder].findIndex((answer, start) => start >= from && answer !== "away");
  return FOLDERS[folder][read] === "key" ? read : undefined;
}

const db = openInMemoryDatabase();
const settings = new SettingsStore(db);

/** Runs four starts of this version and answers the notes each showed. */
async function starts(
  history: (typeof HISTORIES)[keyof typeof HISTORIES],
  pair: [Project, Project],
  failsFirst: boolean,
): Promise<string[][]> {
  let clock = 1_000;
  const launch = (version: string) =>
    new ReleaseNotesService(
      {
        settings,
        isOpen: () => false,
        catalog: () => ({ kind: "unavailable" }),
        createNote: (_note, record) => record("card-release-note"),
        keepPicture: () => undefined,
        githubSignedIn: () => false,
        now: () => (clock += 1_000),
      },
      { version, source: null },
    ).reconcile();
  const profile = "legacy" in history ? "legacy" : "fresh";
  const record: ReleaseTrackingRecord = { ...settings.getReleaseTracking(), profile };
  settings.setReleaseTracking(record);
  // Past the first conversation, from which on a start records its version.
  settings.setFirstRun({ ...settings.getFirstRun(), welcomeState: "skipped" });
  for (const version of history.ran) launch(version);
  for (const [n, { row }] of pair.entries()) {
    const { origin, late } = ROWS[row];
    const id = `p${n}`;
    const addedAt = late ? clock + 1 : n;
    seedProject(db, { id, name: `site-${n}`, path: `/work/${id}`, origin: PLAIN, addedAt });
    db.prepare("UPDATE repos SET origin = ? WHERE id = ?").run(origin, id);
  }
  clock += 1_000;

  const shown: string[][] = [];
  for (let start = 0; start < 4; start++) {
    const notes: string[] = [];
    cleanSavedAddresses(db);
    const note = new AddressKeyNote({
      db,
      tracking: () => settings.getReleaseTracking(),
      projects: () =>
        db.prepare("SELECT id, name, path, origin FROM repos ORDER BY added_at").all() as {
          id: string;
          name: string;
          path: string;
          origin: string;
        }[],
      readFolder: async (path) => {
        const answer = FOLDERS[(pair[Number(path.at(-1))] as Project).folder][start];
        if (answer === "away") throw new Error("The folder is out of reach.");
        return answer === "key" ? { place: "git.example.com" } : undefined;
      },
      createNote: (made, save) =>
        db.transaction(() => {
          save();
          if (failsFirst && start === 0) throw new Error("The card could not be saved.");
          notes.push(JSON.stringify(made));
        })(),
    });
    note.listFolders();
    launch("0.8.26");
    await note.tell().catch(() => undefined);
    shown.push(notes);
    expect(JSON.stringify([notes, addressKeysToTell(db)])).not.toContain(KEY);
  }
  return shown;
}

// Split this finely so that no test comes near its time limit on a busy computer.
const CASES = (Object.keys(HISTORIES) as (keyof typeof HISTORIES)[]).flatMap((history) =>
  (Object.keys(ROWS) as Row[]).flatMap((row) =>
    [false, true].map((failsFirst) => ({ history, row, failsFirst })),
  ),
);

it.each(CASES)(
  "names each project once and no other after $history, a row that $row, first note failing: $failsFirst",
  async ({ history: name, row, failsFirst }) => {
    const history = HISTORIES[name];
    for (const first of PROJECTS.filter((project) => project.row === row))
      for (const second of PROJECTS) {
        const pair: [Project, Project] = [first, second];
        db.exec("BEGIN");
        const shown = await starts(history, pair, failsFirst);
        db.exec("ROLLBACK");
        const due = (from: number) =>
          pair.map((project) => namedAt(project, history.cleaned, from));
        // A note that was not saved leaves everything it read to the next start.
        const at = failsFirst && due(0).includes(0) ? due(1) : due(0);
        const expected = [0, 1, 2, 3].map((start) =>
          at.flatMap((named, n) => (named === start ? [`site-${n}`] : [])),
        );
        const said = JSON.stringify(pair);
        // One note a start at most, whatever it found.
        expect(
          shown.map((notes) => notes.length),
          said,
        ).toEqual(expected.map((names) => Math.min(names.length, 1)));
        expect(
          shown.map((notes) => ["site-0", "site-1"].filter((site) => notes.join().includes(site))),
          said,
        ).toEqual(expected);
      }
  },
);
