import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { cardLabelKey, parsePlainLabelRows } from "../../scripts/interaction-metrics";
import { addressKeysToTell } from "../../src/core/storage/addressKeysToTell";
import { openDatabase } from "../../src/core/storage/db";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { seedProject } from "./projectSeed";
import { shownCard } from "./stack";

/**
 * The note that asks the person to replace a key an earlier version saved
 * (docs/saved-data/project-addresses.md, "Telling the person"), in the built
 * app: a start reads the project's folder with real git, and the note is the
 * card on show. Source: INF-23877's approved card. Whom it names, over every
 * order of starts, is `src/core/workspace/addressKeyNote.bounded.test.ts`'s.
 */

const KEY = "made-up-key";
const HELD = `https://sam:${KEY}@git.example.com/bakery/site.git`;
const PROJECT = "bakery";
const TITLE = m.projectsAddressKeyTitle({ project: PROJECT });
const PLAIN_LABELS = join(process.cwd(), "tests", "fixtures", "plain-language", "labels.jsonl");
const DAY_MS = 86_400_000;

test("a start tells the person to replace the key their project's folder holds", async () => {
  const userDataDir = scratchDir("infinitary-address-key-note-");
  const folder = join(userDataDir, "bakery");
  const git = (...args: string[]) => execFileSync("git", args, { stdio: "pipe" });
  git("init", "--quiet", "--initial-branch=main", folder);
  git("-C", folder, "remote", "add", "origin", HELD);
  // The address leads back to the folder, so nothing reaches for the host.
  git("-C", folder, "config", `url.${folder}.insteadOf`, HELD);
  // A profile whose project an earlier version added, and version 0.8.25 cleaned.
  const db = openDatabase(userDataDir);
  const settings = new SettingsStore(db);
  const updatedAt = Date.now() - DAY_MS;
  settings.setReleaseTracking({
    ...settings.getReleaseTracking(),
    baseline: { version: "0.8.25", source: null, recordedAt: updatedAt },
    previous: { version: "0.8.24", source: null, recordedAt: updatedAt - DAY_MS },
  });
  seedProject(db, {
    id: "repo-bakery",
    name: PROJECT,
    path: folder,
    origin: "https://git.example.com/bakery/site.git",
    addedAt: updatedAt - DAY_MS,
  });
  db.close();

  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page } = launched;
    await expect(shownCard(page, TITLE)).toBeVisible();
    const body = cardBody(page, TITLE).locator("body");
    await expect(body).toContainText(m.projectsAddressKeyInFolder({ project: PROJECT }));
    await expect(body).toContainText(m.projectsAddressKeyReplace({ place: "git.example.com" }));
    const cards = await page.evaluate(() => window.infinitary.cards.list());
    expect(JSON.stringify(cards)).not.toContain(KEY);
    // The note's words were read by hand in the plain-language sample: a
    // changed word is read again before it ships.
    const note = cards.find((card) => card.title === TITLE);
    expect(note).toMatchObject({ author: "firstmate", actions: [] });
    const label = parsePlainLabelRows(readFileSync(PLAIN_LABELS, "utf8")).find(
      (row) => row.key === cardLabelKey({ title: note?.title ?? "", body: note?.body ?? "" }),
    );
    expect(label).toMatchObject({ plain: true, from: "tests/e2e/address-key-note.spec.ts" });
  } finally {
    await launched.close();
  }
  const after = openDatabase(userDataDir);
  expect(addressKeysToTell(after)).toEqual({ cleaned: [], folders: [] });
  after.close();
});
