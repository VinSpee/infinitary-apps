import { expect, it } from "vitest";
import { addressKeyNote } from "./addressKeyNote";
import { inLanguage } from "./i18n/current";
import { wordedCardText, wordSaidBody } from "./i18n/said";

/**
 * What the note about saved keys says (docs/saved-data/project-addresses.md,
 * "Telling the person"). Source: INF-23877's approved card. Whom it names and
 * when is `src/core/workspace/addressKeyNote.bounded.test.ts`'s.
 */

/** What a reader sees of a body, a line for each paragraph and row. */
const read = (body: string) =>
  body
    .replace(/<template[^>]*><\/template>/g, "")
    .replace(/<\/(?:p|li)>/g, "\n")
    .replace(/<[^>]*>/g, "")
    .trim()
    .split("\n");

const COPIES =
  "Before version 0.8.25, Infinitary saved such an address with its key, and your models could read it. Infinitary no longer saves the key, but older copies can remain in past conversations and backups.";

it("names the one project and where to replace its key", () => {
  const note = addressKeyNote([{ project: "bakery", place: "git.example.com", inFolder: true }]);
  expect(note.title).toBe("Replace the key in bakery's address");
  const words = [
    `The address in your bakery folder holds a password or access token. ${COPIES}`,
    "Replace the key at git.example.com, and those copies are harmless. Git in the folder signs in with the same key, so update the address there too.",
  ];
  expect(read(note.body)).toEqual(words);
  expect(read(note.answer).join(" ")).toBe(words.join(" "));
});

it("says nothing of the folder once the folder holds no key", () => {
  const note = addressKeyNote([{ project: "bakery", place: "GitHub", inFolder: false }]);
  expect(read(note.body)).toEqual([
    `The address saved for bakery held a password or access token. ${COPIES}`,
    "Replace the key at GitHub, and those copies are harmless.",
  ]);
});

it("lists several projects in one note, each as it is named", () => {
  const note = addressKeyNote([
    { project: "bakery", place: "git.example.com", inFolder: true },
    { project: "<b>shop</b>", place: null, inFolder: false },
  ]);
  expect(note.title).toBe("Replace the keys in 2 projects' addresses");
  expect(note.body).not.toContain("<b>");
  expect(read(note.body)).toEqual([
    "The addresses of these projects held a password or access token.",
    "bakery git.example.com",
    "&lt;b&gt;shop&lt;/b&gt;",
    COPIES,
    "Replace each key at its code host, and those copies are harmless. Git in a folder that still holds its key signs in with it, so update the address there too.",
  ]);
});

it("is worded in the reader's language when it is shown", () => {
  const note = addressKeyNote([{ project: "bakery", place: "git.example.com", inFolder: true }]);
  inLanguage("de", () => {
    expect(wordedCardText(note.title, note.body)).toBe(
      "Ersetze den Schlüssel in der Adresse von bakery",
    );
    const [which, replace] = read(wordSaidBody(note.body).body);
    expect(which).toContain("Die Adresse in deinem Ordner bakery enthält ein Passwort");
    expect(replace).toContain("Ersetze den Schlüssel auf git.example.com");
  });
});
