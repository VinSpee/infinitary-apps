# The typeat command

`infinitary-browser-axi typeat @ref <text>` (`src/core/axi/browserCommands.ts`) types text at a field's cursor with real keys,
keeping what the field holds (`docs/task-browser.md`,
"Typing at the cursor").

- `fill` replaces what a field holds and sends no key; `typeat` adds to it one key at a time, which a page that lists names after `@` answers.
- It takes one line, and never presses Enter or Tab.
- An answer that stopped early says how many characters the field took and why.

Without its text it exits 2 before reaching the app.
