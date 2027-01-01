# What the command table's parts select

`KEYBOARD_COMMANDS` (`src/shared/keyboardCommands.ts`) takes two parts from files of their own: `keyboardCardCommands.ts` and `keyboardMessageCommands.ts`.
The table alone imports them, so an edit to one selects the unit tests the table selects.
A part another module imports too, even for a type, no longer inherits them.

Rule 14 of `docs/testing.md`, "Journeys on the pull request", stops one import short of the parts.
A row of `FALLBACKS` in `scripts/affected-journeys.ts` requests every journey the table requests.
`tests/unit-reach-keyboard-commands.test.ts` holds both.
