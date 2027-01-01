# A project's address holds no sign-in

Where a project lives is saved, shown and sent without the user name and password or token that can stand in a remote's address.
The folder's own git settings keep the address as the person wrote it, so git there goes on signing in with it.

`withoutSignIn` (`src/shared/forge.ts`) is the one rule:

- A web address loses its whole sign-in, since a token can stand alone as the user name.
- Any other address, such as `ssh://git@host/`, keeps the user name, which says whom to connect as, and loses the password.
- The rest stays letter for letter, so the address still names the same place.
- An address no URL reader takes loses everything up to its last `@`.

`withoutSignIns` applies it to every address inside other text, such as what a failed git prints (`src/core/workspace/gitProcess.ts`).
What a host said is free text, where a password can hold a quote or a slash, so `src/core/workspace/fetchFailure.ts` takes out everything up to the last `@` there.

- **Where an address arrives.**
  `RepoSetup` and `RepoRegistry` read a folder's origin through `folderOrigin`,
  and `saveNewRepo` and `configure`,
  the writers of a project's address,
  apply the rule again.
  A clone runs with the address as given, so its folder keeps the sign-in, and its project is saved without it.
  A setup card holds the address without it, so the clone its button starts uses the person's own sign-in for that host.
- **Where two addresses are compared.**
  The project's address is matched against the folder's with the sign-in taken out,
  in Settings' check,
  a plain Git host's write check (`PlainGitForge`) and the check before a story's range is read (`ChangeContext`).
- **Where an address is handed on.**
  A task's own clone carries the project's remotes, and what its branches follow, without a sign-in (`carrySettings`, `inheritWorktreeRemotes`),
  and the reviewer of an action is told the folder's remotes without one (`trustedPlaces`).
- **When the record opens.**
  `src/core/storage/savedAddresses.ts` reads the project rows and the app's own project cards.
  When an address there holds a sign-in, it takes that sign-in out of every text column of the record, down to JSON inside JSON and a card's markup.
  It looks for the address up to its host, so a text that names no more of it, or was cut short after that, is rewritten too.
  A story, an approval or a brief about the project so goes on naming the same place as its project.
  The rewrite is one transaction, and a second open finds nothing to do.
  The word index beside the record is made again from the cleaned record (`docs/saved-data/task-search-index.md`).
  A start makes the rewrite on the database thread before anything reads a project (`openDatabaseForStart`), and on the main thread when that thread fails.
  That start then writes the record's file anew from its rows, since SQLite leaves the bytes of a row rewritten or removed in the file.
  It takes about 5 s for a record of 500 MB, once, and only starts where the disk has room for the file twice over.
  A settings row saved with the rewrite says the file is still due, so a start that stops first, or a disk short of room, leaves it to the next.

No database migration or saved-data format revision is needed: an older build reads the address as any other.

What the rule does not reach:

- a key in an address's query, or in one git itself reads as holding no sign-in (`https://sam:12/key@host/`);
- a text cut short inside the sign-in itself, which keeps the part before the cut;
- the folder's own git settings, which a crewmate's git reads and a move of the first mate to another computer carries along.

## Telling the person

Versions before 0.8.25 saved the address whole, and the person's models could read it.
The clean-up reaches neither past conversations with models nor older backups, so one note asks the person to replace the key where it signs in, which makes every older copy harmless.

An address holds a key when a password stands in its sign-in, or a user name that is an access token in a form `src/shared/addressKey.ts` lists.
A user name alone in any other form is taken for a name, though the clean-up takes it out of a web address too.

- **Whom it names.**
  The clean-up notes each project whose row held a key, in the same transaction that takes it out.
  The first versions that cleaned, from 0.8.25-alpha.310, kept no such names.
  A profile that ran one of them after an older version therefore has its folders read, once: each project added before that update whose folder's own origin still holds a key.
  The record of versions this profile ran (`docs/release-notes.md`, "Version tracking") says when that was.
- **When it shows.**
  Each start reads what is left and puts one note on top of the stack for every project found, worded for one project or listing several (`src/shared/addressKeyNote.ts`).
  It comes once git has read the folders, so an update's own note can already be on show.
  That one stays up, as any card does while it is read, and closing it shows this one.
  What it told leaves the list in the transaction that saves the note, so a failed save is tried again at the next start, and a folder git cannot read waits for the next start too.
- **What is saved.**
  The `settings` row `address-keys-to-tell` holds project ids alone (`src/core/storage/addressKeysToTell.ts`).
  An older build reads past the row.
  A record an older build opens and saves a key in again is cleaned, and its project named, once more.

The note does not reach:

- a project removed, or given another address in Settings, before the update;
- a project 0.8.25 cleaned whose folder no longer holds the key;
- a token standing alone as the user name in a form not listed.

The release notes carry a line for those.

## Checks

`src/shared/forge.address.bounded.test.ts` checks the rule for every scheme, sign-in, host and path it lists.
`src/core/workspace/projectAddress.bounded.test.ts` checks each way a project's address arrives, with real git at a host that asks for the key.
`src/core/storage/savedAddresses.bounded.test.ts` checks every text column of the record, the thread it runs on and the failed thread.
`src/shared/addressKey.bounded.test.ts` checks which addresses hold a key, and `src/core/workspace/addressKeyNote.bounded.test.ts` whom the note names over every order of versions and starts it lists.
`tests/e2e/address-key-note.spec.ts` shows the note in the built app.
