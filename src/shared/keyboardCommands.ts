import * as m from "./i18n/messages.generated.ts";

import { CARD_BUTTON_COMMANDS, CARD_COMMANDS } from "./keyboardCardCommands.ts";
import {
  type CommandRisk,
  type CommandScope,
  type CommandSection,
  type CommandSections,
  isBrowserCommand,
  type KeyBinding,
  type KeyboardCommand,
  type KeyChord,
  searchWords,
  type WindowCommandRunner,
} from "./keyboardCommandShape.ts";
import { MESSAGE_FIELD_COMMANDS } from "./keyboardMessageCommands.ts";
import { TAKE_BACK_COMMANDS } from "./keyboardTakeBackCommands.ts";

export {
  type CommandRisk,
  type CommandScope,
  type CommandSection,
  type CommandSections,
  isBrowserCommand,
  type KeyBinding,
  type KeyboardCommand,
  type KeyChord,
  searchWords,
  type WindowCommandRunner,
};

/**
 * Every command a key runs. An id is stable: it is how a changed key is
 * remembered, so it is never renamed or reused. Enter, Tab, the Mac's own
 * editing keys and the dictation key are not commands here; they keep their
 * own owners (docs/keyboard.md).
 */
export const KEYBOARD_COMMANDS = {
  // The window's own commands, in the order command search lists them.
  "commands.search": {
    get label() {
      return m.commandCommandsSearch();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "k", meta: true }],
  },
  // The way back from wherever focus is, a card's or a panel's frame included.
  "focus.main-message": {
    get label() {
      return m.commandFocusMainMessage();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "l", meta: true }],
  },
  // The card's one field (INF-924): a reply, or words for a choice.
  "focus.card-reply": {
    get label() {
      return m.commandFocusCardReply();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "l", meta: true, shift: true }],
    get searchWords() {
      return searchWords(m.commandFocusCardReplyWords());
    },
  },
  // The shown card's own places (docs/keyboard.md, "Cards and frames"):
  // its body to read and answer, and its buttons. No key of their own yet:
  // chosen by name, and a person may give them one.
  "focus.card-body": {
    get label() {
      return m.commandFocusCardBody();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
  },
  // Focus only: a button is pressed by its own key, through the click's checks.
  "focus.card-actions": {
    get label() {
      return m.commandFocusCardActions();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
  },
  ...CARD_BUTTON_COMMANDS,
  // The window's parts in turn (docs/keyboard.md, "Parts of the window"):
  // F6 as other desktop apps move between their panes. A function key needs
  // no modifier; on a Mac it may need Fn, so it can be changed like any key.
  "regions.next": {
    get label() {
      return m.commandRegionsNext();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "F6" }],
  },
  "regions.previous": {
    get label() {
      return m.commandRegionsPrevious();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "F6", shift: true }],
  },
  // The part of the window in a direction from the one focus is in
  // (docs/keyboard.md, "Parts of the window"), read from where each part is
  // drawn now. No key of their own: chosen by name, or given one.
  "regions.left": {
    get label() {
      return m.commandRegionsLeft();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandRegionsLeftWords());
    },
  },
  "regions.down": {
    get label() {
      return m.commandRegionsDown();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandRegionsDownWords());
    },
  },
  "regions.up": {
    get label() {
      return m.commandRegionsUp();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandRegionsUpWords());
    },
  },
  "regions.right": {
    get label() {
      return m.commandRegionsRight();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandRegionsRightWords());
    },
  },
  // A key of a person's own for the arrows, Home, End, the page keys and
  // Escape (docs/keyboard.md, "Moving by a key of your own"): each presses
  // its key where focus is, so it does what that key does there. The main
  // process runs them, because only it can press a real key in the window's
  // page. No key of their own: given one, or chosen by name.
  "move.left": {
    get label() {
      return m.commandMoveLeft();
    },
    scope: "window",
    runs: "main",
    repeat: true,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandMoveLeftWords());
    },
  },
  "move.down": {
    get label() {
      return m.commandMoveDown();
    },
    scope: "window",
    runs: "main",
    repeat: true,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandMoveDownWords());
    },
  },
  "move.up": {
    get label() {
      return m.commandMoveUp();
    },
    scope: "window",
    runs: "main",
    repeat: true,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandMoveUpWords());
    },
  },
  "move.right": {
    get label() {
      return m.commandMoveRight();
    },
    scope: "window",
    runs: "main",
    repeat: true,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandMoveRightWords());
    },
  },
  "move.first": {
    get label() {
      return m.commandMoveFirst();
    },
    scope: "window",
    runs: "main",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandMoveFirstWords());
    },
  },
  "move.last": {
    get label() {
      return m.commandMoveLast();
    },
    scope: "window",
    runs: "main",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandMoveLastWords());
    },
  },
  "move.page-up": {
    get label() {
      return m.commandMovePageUp();
    },
    scope: "window",
    runs: "main",
    repeat: true,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandMovePageUpWords());
    },
  },
  "move.page-down": {
    get label() {
      return m.commandMovePageDown();
    },
    scope: "window",
    runs: "main",
    repeat: true,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandMovePageDownWords());
    },
  },
  cancel: {
    get label() {
      return m.commandCancel();
    },
    scope: "window",
    runs: "main",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCancelWords());
    },
  },
  "crew.browse": {
    get label() {
      return m.commandCrewBrowse();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "c", meta: true, shift: true }],
  },
  "computers.previous": {
    get label() {
      return m.commandComputersPrevious();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
  },
  "computers.next": {
    get label() {
      return m.commandComputersNext();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
  },
  // The top bar's project pill (docs/project-focus.md): its row opens with
  // focus on the pills, and focus leaves by name.
  "project-focus.open": {
    get label() {
      return m.commandProjectFocusOpen();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [{ key: "p", meta: true, shift: true }],
    get searchWords() {
      return searchWords(m.commandProjectFocusOpenWords());
    },
  },
  "project-focus.clear": {
    get label() {
      return m.commandProjectFocusClear();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandProjectFocusClearWords());
    },
  },
  // The top line's switcher between kept first mates (docs/view.md, "Several first mates").
  "first-mates.open": {
    get label() {
      return m.commandFirstMatesOpen();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "i", meta: true }],
    get searchWords() {
      return searchWords(m.commandFirstMatesOpenWords());
    },
  },
  // ⇧⌘[ as a Mac reports it while ⌘ is down (`[` with Shift), and as the
  // shifted character other input reports (`{` with Shift).
  "cards.previous": {
    get label() {
      return m.commandCardsPrevious();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [
      { key: "[", meta: true, shift: true },
      { key: "{", meta: true, shift: true },
    ],
  },
  "cards.next": {
    get label() {
      return m.commandCardsNext();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [
      { key: "]", meta: true, shift: true },
      { key: "}", meta: true, shift: true },
    ],
  },
  // INF-4541: "N new" in keys - the next new card besides the shown one,
  // beside ⇧⌘] for the next card; ⌥ held as a Mac reports it while ⌘ is down.
  "cards.next-new": {
    get label() {
      return m.commandCardsNextNew();
    },
    get searchWords() {
      return searchWords(m.commandCardsNextNewWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [
      { key: "]", meta: true, alt: true, shift: true },
      { key: "}", meta: true, alt: true, shift: true },
    ],
  },
  // The list view of the main stage (docs/renderer.md, "The list view"),
  // shared by every window; the key is the switch beside the pager's.
  "cards.view": {
    get label() {
      return m.commandCardsView();
    },
    get searchWords() {
      return searchWords(m.commandCardsViewWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [{ key: "u", meta: true, shift: true }],
  },
  // The stage's views in their row, list, stack and conversation
  // (docs/renderer.md, "The center views"). On a Ctrl system Ctrl+Alt and
  // an arrow is the desktop's (`systemChord`), so there they have no key.
  "views.left": {
    get label() {
      return m.commandViewsLeft();
    },
    get searchWords() {
      return searchWords(m.commandViewsLeftWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [{ key: "ArrowLeft", meta: true, alt: true }],
  },
  "views.right": {
    get label() {
      return m.commandViewsRight();
    },
    get searchWords() {
      return searchWords(m.commandViewsRightWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [{ key: "ArrowRight", meta: true, alt: true }],
  },
  "cards.minimize": {
    get label() {
      return m.commandCardsMinimize();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [{ key: "m", meta: true, shift: true }],
  },
  // INF-4002: every entry on the stage gets what its own minus does, in one
  // move; on an empty stage the same key brings back every card put aside.
  // ⌥ means every, as ⌥⌘M minimizes every window of a Mac app.
  "cards.minimize-all": {
    get label() {
      return m.commandCardsMinimizeAll();
    },
    get searchWords() {
      return searchWords(m.commandCardsMinimizeAllWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [{ key: "m", meta: true, alt: true, shift: true }],
  },
  "cards.done": {
    get label() {
      return m.commandCardsDone();
    },
    get searchWords() {
      return searchWords(m.commandCardsDoneWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "close",
    keys: [],
  },
  "cards.share-version": {
    get label() {
      return m.commandCardsShareVersion();
    },
    get searchWords() {
      return searchWords(m.commandCardsShareVersionWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
  },
  // INF-3108: the shown decision's way to say no, the app's Decline or the
  // author's own, chosen by name; ⌘1-⌘4 also reach it by its place.
  "cards.decline": {
    get label() {
      return m.commandCardsDecline();
    },
    get searchWords() {
      return searchWords(m.commandCardsDeclineWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "close",
    keys: [],
  },
  ...CARD_COMMANDS,
  "settings.open": {
    get label() {
      return m.commandSettingsOpen();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: ",", meta: true }],
  },
  // Chosen by name, and from the app menu's Keyboard Settings…, which no
  // change of keys can take away.
  "settings.keyboard": {
    get label() {
      return m.commandSettingsKeyboard();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
  },
  // Settings → Panels (INF-2344), chosen by name: no default key.
  "settings.panels": {
    get label() {
      return m.commandSettingsPanels();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandSettingsPanelsWords());
    },
  },
  // The update notice is also reached by name; opening it grants no installation consent.
  "updates.show": {
    get label() {
      return m.commandUpdatesShow();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandUpdatesShowWords());
    },
  },
  // INF-2245: the update notice's Update later, chosen by name while an
  // update saves the crew's work; a person may give it a key.
  "updates.later": {
    get label() {
      return m.commandUpdatesLater();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandUpdatesLaterWords());
    },
  },
  // INF-2073: Settings → General's Check for updates, chosen by name; a person may give it a key.
  "updates.check": {
    get label() {
      return m.commandUpdatesCheck();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandUpdatesCheckWords());
    },
  },
  // INF-4012 direction 1: on a Mac that controls another, Settings → General's
  // row for the first mate's computer's update, chosen by name; it asks before
  // anything installs.
  "updates.home": {
    get label() {
      return m.commandHomeUpdate();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandHomeUpdateWords());
    },
  },
  // The newest release note again (docs/release-notes.md "Reading a note
  // again"): chosen by name, and from the Help menu's What's New, like
  // Keyboard settings; a person may give it a key.
  "whats-new.show": {
    get label() {
      return m.commandWhatsNewShow();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandWhatsNewShowWords());
    },
  },
  // /feedback in the main message box (docs/feedback.md): chosen by name,
  // and from the Help menu's Send Feedback; a person may give it a key.
  "feedback.start": {
    get label() {
      return m.commandFeedbackStart();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandFeedbackStartWords());
    },
  },
  // The conversation at the front, at its newest round (docs/composer.md
  // "The conversation"): chosen by name, so it opens after the line above
  // the input has faded too. Its id is the one the reply note had, so a key
  // the captain bound to it keeps working.
  "firstmate.reply": {
    get label() {
      return m.commandFirstmateReply();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandFirstmateReplyWords());
    },
  },
  // A call with the first mate (docs/live-voice.md): the same key starts
  // one and ends the one on.
  "call.toggle": {
    get label() {
      return m.commandCallToggle();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "c", meta: true, alt: true }],
    get searchWords() {
      return searchWords(m.commandCallToggleWords());
    },
    section: "calls",
  },
  // Mute on a call (docs/live-voice.md, "Mute"): the dictation key is its
  // everyday key, so it has no default key of its own.
  "call.mute": {
    get label() {
      return m.commandCallMute();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCallMuteWords());
    },
    section: "calls",
  },
  // Ending the first mate's turn (docs/composer.md, "Interrupting your first
  // mate"): chosen by name anywhere; ⌃C is the message box's own fixed key.
  "firstmate.interrupt": {
    get label() {
      return m.commandFirstmateInterrupt();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "close",
    keys: [],
    get searchWords() {
      return searchWords(m.commandFirstmateInterruptWords());
    },
  },
  ...TAKE_BACK_COMMANDS,
  "settings.runbooks": {
    get label() {
      return m.commandSettingsRunbooks();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandSettingsRunbooksWords());
    },
  },
  "runbooks.open-folder": {
    get label() {
      return m.commandRunbooksOpenFolder();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandRunbooksOpenFolderWords());
    },
  },
  // Settings → Community, chosen by name: it has no default key.
  "settings.community": {
    get label() {
      return m.commandSettingsCommunity();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandSettingsCommunityWords());
    },
  },
  // Settings → Usage (docs/usage.md), chosen by name: it has no default key.
  "settings.usage": {
    get label() {
      return m.commandSettingsUsage();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandSettingsUsageWords());
    },
  },
  // Settings → Automation (docs/automation.md), chosen by name: no default key.
  "settings.automation": {
    get label() {
      return m.commandSettingsAutomation();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandSettingsAutomationWords());
    },
  },
  // Settings → Integrations (docs/integrations.md), chosen by name: no default key.
  "settings.integrations": {
    get label() {
      return m.commandSettingsIntegrations();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandSettingsIntegrationsWords());
    },
  },
  "settings.secrets": {
    get label() {
      return m.commandSettingsSecrets();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandSettingsSecretsWords());
    },
    section: "secretsTab",
  },
  // INF-4718's plan, piece 2: starts the ask to move secrets from another tool
  // in the message box, for the captain to name the tool; no default key.
  "secrets.move": {
    get label() {
      return m.commandSecretsMove();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandSecretsMoveWords());
    },
    section: "secrets",
  },
  // INF-9424's plan, part 3: picks a kunchenguid/firstmate folder (or drafts
  // the words alone in a view) and goes home with the migration ask drafted in
  // the message box without sending; no default key.
  "projects.move-from-firstmate": {
    get label() {
      return m.commandProjectsMoveFromFirstmate();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandProjectsMoveFromFirstmateWords());
    },
  },
  // Every running automation paused at once, as Settings → Automation's
  // Pause all does; it opens Automation so the change is seen. No default key.
  "automation.pause-all": {
    get label() {
      return m.commandAutomationPauseAll();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandAutomationPauseAllWords());
    },
  },
  // The ambient music on or off (docs/ambient-music.md), kept for this
  // window like Settings → Appearance's switch. ⌥⌘P, P for play (INF-5053).
  "ambient.toggle": {
    get label() {
      return m.commandAmbientToggle();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [{ key: "p", meta: true, alt: true }],
    get searchWords() {
      return searchWords(m.commandAmbientToggleWords());
    },
  },
  // The sound button's style list (docs/ambient-music.md), open on the
  // chosen style; it turns the music on first if it was off. No default key.
  "ambient.style": {
    get label() {
      return m.commandAmbientStyle();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandAmbientStyleWords());
    },
  },
  // Shows or hides emails, network addresses and keys on screen
  // (docs/private-details.md), like Settings → General's switch. ⌥⌘S, S for
  // show.
  "private.toggle": {
    get label() {
      return m.commandPrivateToggle();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [{ key: "s", meta: true, alt: true }],
    get searchWords() {
      return searchWords(m.commandPrivateToggleWords());
    },
  },
  // Settings → Appearance's Group crew animation, one command for each of its
  // three choices (docs/crew-orbits.md, "Grouping the crew"). No default keys.
  "crew-grouping.computer": {
    get label() {
      return m.commandCrewGroupingComputer();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCrewGroupingComputerWords());
    },
  },
  "crew-grouping.project": {
    get label() {
      return m.commandCrewGroupingProject();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCrewGroupingProjectWords());
    },
  },
  "crew-grouping.none": {
    get label() {
      return m.commandCrewGroupingNone();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCrewGroupingNoneWords());
    },
  },
  // Tokens or estimated dollars, everywhere in Usage at once; it opens
  // Usage, so the switch is seen, and the core remembers the choice.
  "usage.unit": {
    get label() {
      return m.commandUsageUnit();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandUsageUnitWords());
    },
  },
  // Usage's Wrapped view (docs/usage.md, "Wrapped"): opens Usage with the
  // picture to post. No default key.
  "usage.wrapped": {
    get label() {
      return m.commandUsageWrapped();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandUsageWrappedWords());
    },
  },
  // Every account's allowance read again, as the spent-allowance card's
  // Recheck allowance and Subscriptions' Refresh do: a login switched
  // elsewhere is read first (docs/quota.md "A changed login"). No default key.
  "allowance.recheck": {
    get label() {
      return m.commandAllowanceRecheck();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandAllowanceRecheckWords());
    },
  },
  // The allowance reader sheet on the first Claude Code access row of this
  // Mac's, with focus on its command (docs/quota.md, "An allowance reader").
  // No default key.
  "allowance.reader": {
    get label() {
      return m.commandAllowanceReader();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandAllowanceReaderWords());
    },
  },
  // The spending budget sheet on the first pay-per-use account of the first
  // mate's computer that takes one, with focus on its amount
  // (docs/quota.md, "A spending budget"). No default key.
  "allowance.budget": {
    get label() {
      return m.commandAllowanceBudget();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandAllowanceBudgetWords());
    },
  },
  // Check for new models on every account of this Mac's that has a free read,
  // as each row's menu item does, opening Subscriptions so each row says how
  // its check ended (docs/model-lists.md, "Checking one account now"). No default key.
  "models.check": {
    get label() {
      return m.commandModelsCheck();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandModelsCheckWords());
    },
  },
  // This Mac's own SSH connections to the Macs it added by their address,
  // each it stopped trying tried once more (docs/devices.md, "Through the
  // home's SSH"); chosen by name, and only where Devices shows.
  "devices.try-again": {
    get label() {
      return m.commandDevicesTryAgain();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandDevicesTryAgainWords());
    },
    section: "devices",
  },
  // Control too, as the window always took it; the menu shows the first.
  "size.larger": {
    get label() {
      return m.commandSizeLarger();
    },
    scope: "window",
    runs: "main",
    repeat: true,
    risk: "view",
    keys: [
      { key: "+", meta: true },
      { key: "=", meta: true },
      { key: "+", ctrl: true },
      { key: "=", ctrl: true },
    ],
  },
  "size.smaller": {
    get label() {
      return m.commandSizeSmaller();
    },
    scope: "window",
    runs: "main",
    repeat: true,
    risk: "view",
    keys: [
      { key: "-", meta: true },
      { key: "-", ctrl: true },
    ],
  },
  "size.reset": {
    get label() {
      return m.commandSizeReset();
    },
    scope: "window",
    runs: "main",
    repeat: true,
    risk: "view",
    keys: [
      { key: "0", meta: true },
      { key: "0", ctrl: true },
    ],
  },
  "cards.go-to": {
    get label() {
      return m.commandCardsGoTo();
    },
    get searchWords() {
      return searchWords(m.commandCardsGoToWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
  },
  // Chosen by name, with no default key, as Go to a card is; a call's voice names the section instead (`runVoiceMove`).
  "cards.show-section": {
    get label() {
      return m.commandCardsShowSection();
    },
    get searchWords() {
      return searchWords(m.commandCardsShowSectionWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
  },
  // Chosen by name, with no default key, as Go to a card is.
  "settings.find": {
    get label() {
      return m.commandSettingsFind();
    },
    get searchWords() {
      return searchWords(m.commandSettingsFindWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
  },
  ...MESSAGE_FIELD_COMMANDS,
} as const satisfies Record<string, KeyboardCommand>;
