# Predicted changes

A predicted change is a press the window draws as done before the first mate's computer has answered, and takes back if it was not done.

## Intended use

Make every press feel the same from any computer, however slow the link:
the window shows what the press changes within a frame,
and the first mate's computer stays the only one that decides whether it happened.
No control draws its own guess.
Each change request names what it changes in one table,
and one ledger draws the requests under way over what the first mate's computer last said.

## When to use it, and when not

Use it for a press whose result the window already knows from the press alone, such as a card put aside, a message sent, a task pinned or a switch turned in Settings.
Do not predict what only the first mate's computer can judge,
such as whether a merge lands,
a sign-in works or which task Start again files:
its control reads as working within a frame,
and nothing is drawn as done.
Do not predict an open: what it brings forward has to be read first.
Do not keep a flag, a hidden id or a copied list in a control to make it look quicker; class its request instead.
Do not queue a press for later: out of reach, it is refused where it is made, in words.
The one exception waits on purpose: a press that closes a card is held 4 seconds for Undo ("The wait before a send").

## Owner and entry points

- The table: `CHANGE_PRESSES` and `unclassedChanges` in [`../src/shared/changePresses.ts`](../src/shared/changePresses.ts), keyed by the contract's change channels.
  Its Settings rows, for sign-ins, devices, models, secrets, upkeep and knowledge too, stand in [`../src/shared/settingsChangePresses.ts`](../src/shared/settingsChangePresses.ts).
- What a press draws and what shows it was done, which the phones replay from the same fixture:
  - for cards, `foldCards` and `cardEvidence` in [`../src/shared/intents.ts`](../src/shared/intents.ts);
  - for messages, `foldTurn`, `foldPage` and `turnEvidence`, and for the first mate's turn `foldRunning` and `interruptEvidence`, in [`../src/shared/turnIntents.ts`](../src/shared/turnIntents.ts);
  - for tasks and lines to a crewmate, `foldTask`, `foldTranscript` and `taskEvidence` in [`../src/shared/taskIntents.ts`](../src/shared/taskIntents.ts).
- The door:
  `createChangeDoor` in [`../src/preload/changeDoor.ts`](../src/preload/changeDoor.ts),
  which `createApi` puts under every request the desktop window and the browser page make,
  and which tells the page of each change before it leaves and once it is answered (`changes.follow`).
- The step every ledger takes: `stepPresses` in [`../src/renderer/src/app/pressSteps.ts`](../src/renderer/src/app/pressSteps.ts), pure.
  Each ledger hands it its own rules (`PressRules`);
  one whose lists only count their lines, as messages do, adds `lines`.
- What a sender may ask of a request:
  whether its answer was lost,
  whether a change can be made now,
  and when the link is back (`sendWatched`,
  `linkNow`,
  `onLinkBack` in [`../src/renderer/src/app/sentChanges.ts`](../src/renderer/src/app/sentChanges.ts)).
- The wait before a card's press is sent:
  `stepWait` and `choiceWaits` in [`../src/renderer/src/app/pressWait.ts`](../src/renderer/src/app/pressWait.ts),
  pure,
  driven by `holdPress` in `predictedCards.ts`.
- The ledger of cards,
  messages and tasks:
  `stepLedger`,
  `drawnCards`,
  `drawnThread`,
  `drawnTurn` and `drawnRunning` in [`../src/renderer/src/app/pressLedger.ts`](../src/renderer/src/app/pressLedger.ts),
  pure.
- The pressed cards' pages: `selectSlots` in [`../src/renderer/src/cards/stageSlots.ts`](../src/renderer/src/cards/stageSlots.ts), given `pressedAway` from the ledger.
- The window's lists: `predictionSlice`, `sendPress`, `sendChange` and `pressTogether` in [`../src/renderer/src/app/predictedCards.ts`](../src/renderer/src/app/predictedCards.ts).
  `sendChange` is `sendPress` for a control that says a refusal in its own line:
  a lost press answers it only once it has ended, as made or with "Could not confirm the change", so the control stands as pressed until then.
  `useTaskChange` in [`../src/renderer/src/app/useTaskChange.ts`](../src/renderer/src/app/useTaskChange.ts) is `sendChange` for a task's control that says a refusal in its own line and may leave the screen before the answer:
  on a record,
  a card or a panel's page.
  `sendForAnswer` is `sendPress` for a change the window draws nothing of:
  its control reads as working until the answer, or until the words of why it was not made.
- The tasks: every running read of a board, a record or a transcript is held as the first mate's computer sent it in [`../src/renderer/src/app/homeTasks.ts`](../src/renderer/src/app/homeTasks.ts),
  and [`../src/renderer/src/plugins/reads/appExecutor.ts`](../src/renderer/src/plugins/reads/appExecutor.ts) hands each reader that value with the presses drawn over it, with no read of its own.

- A saved view, in Settings, on Settings' pages on a phone's browser, and on a shared card's link:
  `useSettingSave` in [`../src/renderer/src/settings/useSettingSave.ts`](../src/renderer/src/settings/useSettingSave.ts),
  over `SettingSave` in [`../src/renderer/src/settings/settingSave.ts`](../src/renderer/src/settings/settingSave.ts).
  One outside Settings hands it `sayElsewhere`, where its words go once it is gone.
- The controls that only work until the answer:
  a task's browser (`askBrowser` in [`../src/renderer/src/cards/browserAsks.ts`](../src/renderer/src/cards/browserAsks.ts)),
  a call on another device (`endOtherCall` in [`../src/renderer/src/call/callElsewhere.ts`](../src/renderer/src/call/callElsewhere.ts)),
  a panel's status mark (`PressButton` in [`../src/renderer/src/personal/PanelStatusMark.tsx`](../src/renderer/src/personal/PanelStatusMark.tsx)) and a panel's own buttons (`sendPanelAsk` in [`../src/renderer/src/plugins/panelAsks.ts`](../src/renderer/src/plugins/panelAsks.ts)).
- The check: [`../scripts/press-door.ts`](../scripts/press-door.ts), which `pnpm check` runs.

One writer: `predictedCards.ts` alone writes the drawn cards, threads, last turn and first mate's turn, and each saved view in Settings has one `SettingSave`.
Code that needs what the first mate's computer really holds reads `homeCardsOf`, `homeThreadOf` or `homeTurnOf`, or a saved view's `saved`.
An open conversation folds its own page (`foldPage`) and hands each page it reads to the ledger (`heardPage`),
since a message that waits for Try again may be older than the last turn's two rounds.
A round is told as a message by its `askId`, never by its own `id`, which is its place in the record.

## Operations and lifecycle

A press is `sent`, then `accepted`, `refused` or `lost`:

- **Sent**: drawn over the last list, in the order made.
- **Accepted**: it stays drawn until a list shows it, or for 15 seconds (`PRESS_WAIT_MS`), then goes with nothing said.
  While updates its answer went ahead of are still on their way (`linkNow().behind`, `docs/connection.md`, "Pacing and liveness"), the wait starts over, since the list that shows it is among them.
  It also starts over while the window reads the cards again after a drop, until that read lands or fails.
- **Refused**, by an error or by a `{ refusal }` or `{ ok: false }` inside the answer:
  it goes at once,
  the card is back in its place with the words of the refusal,
  and in front unless the person has pressed something since.
  Its body never left: the stage keeps a pressed card's page alive, unseen,
  so the body that asked hears the refusal and has lost nothing its script held.
  Only the two pressed last are kept once they have left (`WAITING_LIMIT`),
  since the app serves few scripted pages at once;
  an older one comes back as a fresh page, with the same words of the refusal.
  When the question it answered is gone, no card comes back: what the press carried goes to the message box, with the words of the refusal under it (`refusedPress.ts`).
- **Lost**, when the connection went and the press's own answer never came:
  at the drop,
  or once the link is back for a reply, a button, a Got it,
  a message or a line to a crewmate,
  since the link then asks what became of it (`docs/connection.md`, "A message whose answer was lost").
  It stays drawn until a list asked for after that says whether it was done, or ends quietly when a list had shown it already.
  For a Try again on a message older than the last turn's two rounds, that is the conversation, read back to the page that holds it.
  One lost while such a list is being read gets the next, asked for as soon as that one is in.
  One that was not brings the card, the task or the words back with "Could not confirm the change", and is never sent again.
  One that a later press on the same place has undone since ends with nothing said.

A list that shows the change, or a card that changed or left meanwhile, ends the press quietly; a button's or a Got it's refusal that comes after that is still said.
Presses on one place settle in the order made (`sharePlace`):
a card's place,
the replies in one thread,
the sightings of one card,
the messages,
the Try again of one of them,
the first mate's turn,
the lines to one crewmate,
and, each apart from the others, a task's place in the work, its pin, its tags, its model, its reasoning level and its crewmate's stop.
A list only counts lines, so one more of them, heard while an earlier line's answer is out and a later one waits behind it, may be either's:
the earlier is drawn no more, and waits for its own answer, or for a reading that tells the two apart, before anything is said of it.
A line to a crewmate sent before its transcript has been read counts only the lines stamped later than all the window then held of the task (`since` on `SteerIntent`),
and is drawn alone until the transcript lands (`unreadTranscript`).
Done on a saved answer closes its task only where the answer's own button says so (`Card.noteDone`);
where another of its cards still asks, the answer alone goes and the task stays open.
A task shows in several places, each read on its own, so its press stays drawn until every one of them shows it.
Several presses made as one, such as putting every card aside, are drawn in one move (`pressTogether`).

### The wait before a send

A press that closes a card can be taken back for 4 seconds (`UNDO_MS`),
in the desktop window, the card overlay, the page in a browser and the iPhone, iPad and Android apps.
It is `waiting` first: drawn as done, held in that window alone and not sent.
The crew hear nothing of it, and another window still shows the card and can answer it.
The note, picks, files and pictures stay in the card's draft until the send, so Undo brings back the same live page, with the caret in the field.
A window holds one waiting press.

It ends one way, once:

- **Sent**:
  its time is up,
  another card is pressed,
  the window leaves for another first mate,
  a page in the phone layout is hidden,
  or the window, its tab or the app closes.
  Its request then takes the ledger's own path, as `sent`.
- **Taken back**: Undo, the undo key (`docs/keyboard.md`, "The undo key") or `cards.undo`; nothing is sent and nothing is recorded.
- **Dropped**:
  the link to the first mate's computer went, however briefly,
  or a list shows the card revised, ended, closed or gone.
  It is never sent later, and the card says why.
  When the question it answered is gone, the window's one line does,
  and what the press carried goes to the message box, as for a refusal (`refusedPress.ts`).

The press keeps the version of the card it was made on, and the first mate's computer checks it at the send as it does any press.
The time stands still while the pointer or the keyboard is on Undo.
The pointer counts once it moves there: Undo can come up right under the pointer that made the press, which holds nothing back.
A reply on another card ends no wait.

These go at once, after the press that waits, if any:
Put aside,
Critique and Advise,
a choice that opens something or raises the computer's password prompt,
one that asks first, such as Discard or **Review carefully** on someone else's pull request,
one that keeps its card open,
every choice on a Secrets card,
**Send my answers** on an ended card,
a button in a card's own body,
and what a call's voice chose, which no window sends.

A closing page sends in its `pagehide`, within the event, since it has no later turn.
A phone may suspend a page left for another app without one, so there the page sends as it is hidden.
A quit ends the first mate before its windows, and a switch to another first mate leaves this one,
so the app first asks each window that holds something,
and the card overlay,
to send it (`LeavingWindows` in [`../src/main/leavingWindows.ts`](../src/main/leavingWindows.ts)) and waits for its answer at most 2 seconds.
A send that did not get through leaves the card open; a crash sends nothing.

The cases and the choices that wait are one fixture, `PressWait.json` beside the phone kits' others, which every app with this Undo replays.
The phone apps hold a tap, a throw and a menu pick alike in `PhoneSwipeHold`, and send what waits as the app leaves the front ([the iPhone app](../docs/ios.md), "Cards on the phone").
There Undo leaves the caret out of the field, and its time never stands still.

### A saved view

Each part of Settings reads one view, such as the accounts or the summary point, and `useSettingSave` keeps it;
a shared card's link and the notes that came in from it are kept the same way.
`value` is the view with its presses drawn over it, and `saved` is the last one the first mate's computer sent.

- `save` sends a write whose answer is the new view; `send` sends one whose answer says only that it was done, and reads the view again.
- `draw`, given with either, is the view as the press leaves it.
  It sets what was asked and never flips or counts what it finds, since it is drawn again over later readings.
- Without `draw`, only the first mate's computer can judge the change: nothing changes on screen and its place is in `working` until the answer.
- `at` names the control's place, so a refusal's words (`errors`) stand beside it until that control is pressed again.
  A control in a row with others names it with `rowAt(row, control)`, and `errors` says all of the row's words at the row too.
  A line that reads several places says all of them (`allSaid`), never the first alone.
  Two controls never share a place: one's accepted press would take the other's words away.
- `after` names an earlier press this one means nothing without: it is drawn at once and never sent when that one was not made.

Writes leave one at a time in the order made, and the answer settles the press.
A press still waiting behind another when the link drops goes back with words, and is never sent.
A lost answer can reach the window before word of the drop, so it alone takes back what waits behind it.
Something with an effect of its own, such as what is read again when the view changes, follows `saved`, never `value`.

### Classing a change

A change request that joins the contract needs a row in `CHANGE_PRESSES`, or the typecheck and `pnpm check` fail.
Pick the first that is true:

1. `at-press`: the request alone says what changes on screen.
   For a card,
   a message or a task,
   give the function that reads the change from the request,
   and add its fold and evidence beside the kinds in `src/shared/intents.ts`,
   `turnIntents.ts` or `taskIntents.ts` when none there fits.
   For a saved view, say `over: "saved view"`; the press's own `draw` says what it changes.
2. `working`: only the first mate's computer can say what comes of it.
   Say why, and make its control read as working.
3. `nothing`: the person changed nothing they are looking at.
   Say why.

A request drawn in one use and only answered in another, such as a rule edited and one newly made, is `at-press`.
Where the press is only answered, it goes through `sendForAnswer`, and `WAITS` in `scripts/press-door.ts` names that use with why.

The check refuses, by file and line:

- a change request a window can send that has no class, and a row for one that is gone;
- a request shown at the press that is made outside what draws it,
  which is a saved view's writer, or `sendPress`, `sendChange` or `useTaskChange` for cards, messages and tasks;
- a control that puts what it asks for in a state of its own beside the request;
- a use named in `WAITS` that no longer waits, and a read that names a change.

It reads the source by names and follows a request through the functions that hand it on.
It cannot see one passed as a bare value through props,
a `draw` that says the wrong thing,
a guess kept in the window's store or worked out as a component renders,
or a control that shows nothing while it works; the journeys below hold those.

## Authority

The ledger grants and decides nothing.
A drawn press is never read as consent, as a merge or as a saved answer: those are the first mate's computer's own records.
What a request may do, and to whom it answers, stays with its owner.

## Compositions

- Cards: put aside, bring back, Got it, close, a card's buttons, Merge included, a reply and a sighting ([cards-and-consent.md](cards-and-consent.md)).
- Messages: one sent or edited, one taken back, and Try again on one an interrupt set aside ([the message box](../docs/composer.md)).
- The first mate's turn: its interrupt ([the message box](../docs/composer.md), "Interrupting your first mate").
- Tasks:
  Start,
  Start now on a task that waits for room,
  Continue,
  Done,
  Decline,
  Close as done,
  Drop,
  Stop,
  queue and take out of the queue,
  pin,
  tags,
  and the model and reasoning switches,
  on the board,
  the row and the record at once ([the task board](../docs/task-board.md),
  [the record](../docs/task-record.md)).
- A crewmate: a line to it and the stop of its turn ([the Crewmate tab](../docs/task-card-tabs.md)).
- The Tasks row: a click on a row whose card is put aside brings the card back at the press, and one that is refused leaves it put aside and says why.
  A window on another computer has read that card's thread by then, since the stage draws no card before it ([the renderer](../docs/renderer.md)).
- A shared card's link:
  whether it shows the decision,
  each social preview and a note removed are drawn;
  making,
  updating and ending the link work until the share service answers ([card links](../docs/card-links.md)).
- A task's browser: Stop, Open again, Back, Forward and Reload work until its computer answers, never read as done ([the task browser](../docs/task-browser.md)).
- A call on another device: End works until the call is over ([calls](../docs/live-voice/a-call-on-another-device.md)).
- A panel: its header's dot reads as working while a press in it waits for its own work, a connected service or a setting ([panels](../docs/ui-plugins.md)).
  What a panel asks by itself, such as on a timer, shows nothing.
  A button in its status mark works until the answer, and says there why it was not made.
- A window on another computer and the page in a browser take the same path as the first mate's own window ([the view](../docs/view.md), [the browser door](../docs/browser-door.md)).
- The phones keep a ledger of their own with the same rules ([the iPhone app](../docs/ios.md), "Changes show at the tap").

## Failure and recovery

A press that was not made says so where it was made:
on its card,
under its reply, message or line to a crewmate with the words back in the field,
under its row or in the record's footer,
in the board's own line,
or in a line below the message box when its card is not on the stage,
its control has no line of its own,
or its record, card or panel left the screen before the answer came.
It is said in one of them alone, so a panel's page that left hears a refusal with no words.
A collapsed panel that keeps its page running, as the Tasks panel does,
still says it under its own row,
where it waits until the panel is opened;
once that page is let go, the line below the message box says it.
A lost press that was not made ends without words in four cases alone:
its task closed meanwhile,
the first mate's turn it named ended,
its message was tried again elsewhere,
or a later press took over its place.
Those words go as the card or the control is pressed again, and a card's as it is replied to;
those about a message or the first mate's turn go as the next press on either is made.
A reading of the last turn asked for before the answer to a take back or a Try again is read again,
since no list repeats that answer (`turnReadBehind`).
A button in a card's own body hears its refusal too,
and after a lost answer it hears nothing until a list says whether the press was made.
The card overlay leaves with its last card only once that card's press is settled and its answer dealt with (`pressUnderWay`),
since nothing else would show the refusal, on the card or in the message box.
A lost answer that no list settles is asked about again every 15 seconds while the first mate's computer is in reach, so no press waits for good.
An older list still on its way when a newer reading overtook it can draw a card as it was for the moment until the lists behind it land.
Closing the window sends a waiting press and drops the ledger: the next one draws the lists as they are.
Why a press in Settings was not made is said once its place is gone too:
on the project's or the automation's line when only its page was left,
and otherwise in the window's one line for it, under the message box or at the foot of Settings (`pressNotice`).
A press whose answer was lost, in a part of Settings since left, is said there as not confirmed when the first mate's computer cannot be read.

## Uses

- The card stage and the list of open cards, by mouse, by key, from the call's voice and from a card's own page.
- The card panel over other apps, and a card's thread.
- The last turn above the message box, and the conversation view.
- The Tasks panel, the board, a task's record and its Crewmate tab, and a panel of the person's own that runs or pins a task.
- Every switch, picker and row action in Settings, on a phone's browser too.
- The share panel of a card, and the notes that came in from its link.
- A task's browser, a call on another device and every panel's own buttons.

## Checks

- [`../tests/browser/record-closed-before-answer.test.tsx`](../tests/browser/record-closed-before-answer.test.tsx):
  a refusal or a lost answer that finds its record closed is said below the message box,
  and a record kept behind the Crewmate tab does not say it again as it returns.
- [`../tests/browser/crewmate-tab-unread-send.test.tsx`](../tests/browser/crewmate-tab-unread-send.test.tsx):
  a line sent before its transcript is read shows once, in the tab and beside the browser page, and a refusal gives its words back.
- [`../tests/browser/panel-status-mark-refused.test.tsx`](../tests/browser/panel-status-mark-refused.test.tsx):
  a status mark's button that was refused, or pressed out of reach, says why beside it.
- [`../src/shared/changePresses.test.ts`](../src/shared/changePresses.test.ts): every change request a window can send has a class.
- [`../tests/press-door.test.ts`](../tests/press-door.test.ts): what the check passes and what it refuses.
- [`../tests/e2e/last-presses.spec.ts`](../tests/e2e/last-presses.spec.ts): a Tasks row, a share switch, a task's browser and a panel's button over a held, cut and slowed link.
- [`../src/renderer/src/app/pressLedger.bounded.test.ts`](../src/renderer/src/app/pressLedger.bounded.test.ts):
  every order of one or two presses on two cards,
  their answers,
  lists and one drop of the link,
  with what the link asks once it is back,
  over the real ledger,
  and what the window says of each once all has landed;
  a press that waits is sent at most once,
  never after Undo, a change to its card or a drop of the link,
  and always ends.
- [`../src/renderer/src/app/pressWait.test.ts`](../src/renderer/src/app/pressWait.test.ts): the shared cases of the wait, and which choices wait.
- [`../tests/e2e/card-undo.spec.ts`](../tests/e2e/card-undo.spec.ts): Undo by press and key, what goes at once, and a window closed or an app quit during the wait.
- [`../src/renderer/src/app/pressLedger.tasks.bounded.test.ts`](../src/renderer/src/app/pressLedger.tasks.bounded.test.ts):
  the same for messages, the first mate's turn, one task and one crewmate,
  with the board open alone and beside the task's record.
- [`../src/shared/intents.test.ts`](../src/shared/intents.test.ts): each kind's fold and evidence, over the fixture the phones replay.
- [`../src/core/tasks/pressedReading.test.ts`](../src/core/tasks/pressedReading.test.ts):
  a drop,
  close as done,
  queue or unqueue is drawn with nothing the home's own reading leaves out,
  against a real record.
- [`../src/renderer/src/app/predictedCards.test.ts`](../src/renderer/src/app/predictedCards.test.ts): where a refused or unconfirmed press leaves its card and words.
- [`../src/renderer/src/app/refusedPress.test.ts`](../src/renderer/src/app/refusedPress.test.ts): what a press refused after its question left puts in the message box.
- [`../src/renderer/src/cards/stageSlots.test.ts`](../src/renderer/src/cards/stageSlots.test.ts) and [`../tests/browser/card-refusal-same-body.test.tsx`](../tests/browser/card-refusal-same-body.test.tsx):
  a card pressed away comes back as the same page when refused.
- [`../src/renderer/src/settings/settingSave.bounded.test.ts`](../src/renderer/src/settings/settingSave.bounded.test.ts):
  every order of two moves on one saved view, their answers and one drop of the link, over the real writer.
- [`../tests/e2e/settings-presses.spec.ts`](../tests/e2e/settings-presses.spec.ts): Settings controls over a held, cut and slowed link.
- [`../src/preload/changeDoor.test.ts`](../src/preload/changeDoor.test.ts): what the page hears of each request, and in what order.
- [`../tests/e2e/card-presses.spec.ts`](../tests/e2e/card-presses.spec.ts):
  two apps over a held and cut link,
  and with the first mate's computer closed;
  [`../tests/e2e/message-task-presses.spec.ts`](../tests/e2e/message-task-presses.spec.ts):
  the same for messages, the first mate's turn, tasks and a crewmate, with each press timed;
  [`../tests/e2e/browser-door.spec.ts`](../tests/e2e/browser-door.spec.ts):
  the same in a browser.

## Where the detail lives

- [The view](../docs/view.md): "Reaching the other Mac" and "Out of reach in the window".
- [The connection](../docs/connection.md): "Catching up", which order lists arrive in.
