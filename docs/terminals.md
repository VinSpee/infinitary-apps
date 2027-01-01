# Terminals

A terminal inside the app: a real shell on one of the person's own computers, drawn in the window they sit at.
Its first use runs a step only the captain can do in that step's own card.

| Piece | Where |
| --- | --- |
| The shapes, limits and orders | `src/shared/terminals.ts` |
| The shells this computer's service runs, each with its kept screen | `src/core/terminals/terminals.ts` (`Terminals`) |
| The characters kept to read again, cut only between escape sequences | `src/core/terminals/terminalLog.ts` (`TerminalLog`, `WholeSequences`) |
| The pseudoterminal | `src/core/terminals/pty.ts` (`spawnPty`, node-pty) |
| A step's shell, its account and folder | `src/core/terminals/stepTerminal.ts` (`startStepTerminal`) |
| The way from the home to each terminal | `src/core/terminals/terminalRoutes.ts` (`TerminalRoutes`, `answerTerminalOrder`) |
| What a window reads next | `src/shared/terminalReader.ts` (`TerminalReader`) |
| One terminal as a window follows it, its link and its keys | `src/renderer/src/terminals/terminalSession.ts` (`TerminalSession`) |
| The drawing | `src/renderer/src/terminals/TerminalView.tsx` (xterm.js) |
| The pane in a step's card | `src/renderer/src/terminals/StepTerminalPane.tsx`, its state `stepTerminals.ts` |

## Where a terminal lives

The shell and its screen live in the long-lived service of the computer the command runs on: the first mate's own, or a computer that runs work.
So a window that closes, reloads or loses its link ends nothing, and another window can go on with the same terminal.
The shell runs as the account that service runs as and raises no rights itself; a command that needs an administrator asks for the password in the terminal, as `sudo` does.
Quitting or updating Infinitary on that computer ends its terminals, as closing a terminal window does.
So every place that asks before an update or restart of it, its button in Settings or on a card, names the steps whose terminals are open there (`src/renderer/src/terminals/openTerminals.ts`).
For its own update the first mate's computer sends those names with the rest the update stops (`stops.terminals`, `src/shared/homeUpdate.ts`), which a window that controls it and both phone apps show.

The home passes each ask on to that computer and keeps none of it (`TerminalRoutes`):
the `inf:computer-terminal:*` orders start a shell,
read,
type,
set the size and hear how it ended (`src/shared/contract-changes/step-terminal-here.md`).
A window reaches them only through the home's `inf:terminal:*` channels, which answer a window acting as the captain and nothing else.
They are no command of the first mate's or a crewmate's, so neither can open, read or type in a terminal.
A policy or switch that keeps a device from controlling the first mate keeps it from these channels too, as from every other.

## The pseudoterminal

node-pty opens it, and its native files stay outside the app's archive, where the system can load and start them.
Its package carries builds for macOS and Windows; `scripts/ready-node-pty.ts` fills its two gaps at install and at each app build.
It gives the Mac's `spawn-helper`,
the small program that starts the shell,
its execute permission,
and it compiles the Linux addon from the package's own source against the Node-API headers npm carries.
A Linux computer with no C++ compiler gets a warning at install and a refusal at the app build.

## Nothing lost, nothing twice

Every window shows what the shell wrote, in order, with nothing lost or repeated up to the 10,000 kept lines (`TERMINAL_KEPT_LINES`), across any drops and reconnects.

- The service numbers every character the shell writes and keeps the newest 4 million; a headless xterm.js draws them all and keeps the screen and its lines.
- A window asks for what comes after the last character it drew, one ask at a time, and the ask waits up to 10 seconds for something new.
  After a drop it asks again from the same character, so an answer lost on the way is read again and an answer that comes twice does not fit and is ignored (`TerminalReader`).
- A window further back than the kept characters gets the kept screen whole as a snapshot, which starts by clearing its own.
- The service passes on output only up to the end of a whole escape sequence, so a snapshot never ends inside one.
- Output that comes faster than the kept screen draws pauses the shell, as a slow terminal does.

`src/core/terminals/inOrder.test.ts` checks the rule on the real log, screen and reader, over every order of writes, reads, lost answers and reconnects up to its bound.
A snapshot redraws the text, its colors and the cursor; it does not carry a changed character set, a saved cursor place or changed tab stops.

## What is kept

What is typed and shown stays in the memory of the service, the home passing it on and the window: nothing writes it to a file, a log or a report, and no model reads it.
Orders between computers are framed only as they are sent (`secret`), and the window's record of its own asks names a terminal ask without its words (`src/preload/readableRequest.ts`).
An ended terminal's screen stays 10 minutes for a window still reading it.
Only a step's result leaves the terminal: its exit status and its last 200 lines go to the step's thread, as from a terminal of the person's own.
A password typed at a prompt that does not echo is never shown,
so it is not in those lines;
words the shell does echo while the person types are left out of them where the service can tell them from the command's own (`src/core/terminals/typedText.ts`),
which is a best effort.

## A step in its card

Run here stands beside Run in Terminal on a step that names a command (`docs/required-actions.md`, "The card").
It opens the terminal in the card, and the card stays up.

1. **Before Return.**
   The pane names the computer and the folder, shows the exact command at a prompt and takes the keyboard.
   Only this window knows of it, and nothing typed goes anywhere: an unheld Return, alone, starts the command.
   With several computers named, a choice stands in place of the name and starts on the one the window is on, or the first the step names.
2. **Starting.**
   The window sends the command it showed, the step's generation and the computer.
   The home refuses when the step changed meanwhile, already runs, or the computer is out of reach or too old, and the pane says so (`TerminalSteps.here`).
   That computer checks the folder and version at that moment and runs the command in the person's login shell, or Windows PowerShell on a PC.
   A start whose answer a drop lost counts as started; how it ended then says what became of it, so nothing runs twice.
   The service holds a run from the moment it is asked to start it, so an ask for how it ended waits for that start and says why when nothing ran.
3. **While it runs.**
   Prompts are answered in place, and Control+C stops a command.
   Every window that reaches the step shows the same terminal; the one the person types in sets its size.
   The card's Run buttons are off until it ends, and say where it runs.
4. **Ended.**
   The exit status and last lines reach the step as from Run in Terminal: 0 completes a step that completes by its command, and anything else offers the step again.
   After a failure the output stays in the card until Close terminal.

A computer whose link drops mid-run is asked again until it answers, also after the home restarts; a terminal its service no longer holds reads as an unknown outcome.

## The installed app

An installed app starts the shell from native files and a helper program its archive cannot hold, which a build from source never shows.
`tests/installed/stepInCard.ts` runs a step there as a person does: one command ends with a failing status, and quitting the app ends another.
Each Linux package's check and the packaged Mac app's run it (`tests/installed/installed-terminal.spec.ts`),
and so does the Windows installer's journey.

## A lost link

When the window's link drops, or a read goes 5 seconds past its wait unanswered, the pane dims, says since when, and refuses keys.
A key pressed meanwhile is dropped and never sent later: a word meant for one prompt must not answer another.
A key whose own send failed is not sent again either.
The pane asks once a second and goes on by itself once the link is back.

## What a window draws

Keys go to the shell while the terminal holds the keyboard, except the window's own (`docs/keyboard.md`, "In a terminal").
Only the service's kept screen answers what a program asks a terminal, such as where the cursor is; a window's drawing answers nothing (`quietTerminal.ts`), or each open window would answer too.
A link a program prints opens nothing, and a program cannot write to the clipboard.
With personal details hidden (`docs/private-details.md`), a terminal this window did not open is covered until Show terminal is pressed; Run here is itself that press in the window it is pressed in.

Run here needs a window that can draw a terminal: the phones, the card overlay and an older Infinitary do not offer it or point to the window, and every other way to run the step stays.
