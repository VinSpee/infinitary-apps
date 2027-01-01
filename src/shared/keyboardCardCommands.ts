import * as m from "./i18n/messages.generated.ts";
import { type KeyboardCommand, searchWords } from "./keyboardCommandShape.ts";

/**
 * The commands of the card shown on the stage: two runs of
 * `KEYBOARD_COMMANDS` (./keyboardCommands.ts), whose rule on ids holds here.
 * Moving between cards and putting one away stay in that table, and so does
 * a command that lists elsewhere, such as `focus.card-reply`, since command
 * search follows the table's order.
 */

/** The shown card's own buttons: its footer choices and the menus beside them. */
export const CARD_BUTTON_COMMANDS = {
  // The shown card's footer choices (docs/keyboard.md): ⌘1 the default,
  // so the recommended step is always the same key, then the rest from the
  // right edge leftward. A digit with ⌘ never types, so a reply and a card
  // body keep their characters. The button's own click still decides: an
  // unanswered question is not sent, and a pending or disabled button does
  // not run.
  "cards.choice-1": {
    get label() {
      return m.commandCardsChoice1();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "close",
    keys: [{ key: "1", meta: true }],
    get searchWords() {
      return searchWords(m.commandCardsChoice1Words());
    },
  },
  "cards.choice-2": {
    get label() {
      return m.commandCardsChoice2();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "close",
    keys: [{ key: "2", meta: true }],
    get searchWords() {
      return searchWords(m.commandCardsChoice2Words());
    },
  },
  "cards.choice-3": {
    get label() {
      return m.commandCardsChoice3();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "close",
    keys: [{ key: "3", meta: true }],
    get searchWords() {
      return searchWords(m.commandCardsChoice3Words());
    },
  },
  "cards.choice-4": {
    get label() {
      return m.commandCardsChoice4();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "close",
    keys: [{ key: "4", meta: true }],
    get searchWords() {
      return searchWords(m.commandCardsChoice4Words());
    },
  },
  // The menu on the shown card's button, a review's models (docs/delivery-rigor.md,
  // "Choosing the model that reviews") or an Allow's yeses
  // (primitives/cards-and-consent.md, "One Allow button with a menu"): opens
  // it, which starts nothing.
  "cards.review-model": {
    get label() {
      return m.commandCardsReviewModel();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "2", meta: true, alt: true }],
    get searchWords() {
      return searchWords(m.commandCardsReviewModelWords());
    },
  },
  // The shown card's Clear beside the picks brought over from an ended card
  // (docs/card-authoring.md, "A question asked again").
  "cards.clear-brought-over": {
    get label() {
      return m.commandCardsClearBroughtOver();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "edit",
    keys: [{ key: "z", meta: true, alt: true }],
    get searchWords() {
      return searchWords(m.commandCardsClearBroughtOverWords());
    },
  },
  // The settings menu on a ready plan card's approval (docs/task-graph.md,
  // "Settings picked at approval"): opens it, which starts nothing.
  "cards.build-settings": {
    get label() {
      return m.commandCardsBuildSettings();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "1", meta: true, alt: true }],
    get searchWords() {
      return searchWords(m.commandCardsBuildSettingsWords());
    },
  },
} as const satisfies Record<string, KeyboardCommand>;

/**
 * What the shown card does and holds: its size, sharing, words, questions and
 * thread, and a task card's tabs, browser page and record.
 */
export const CARD_COMMANDS = {
  "cards.maximize": {
    get label() {
      return m.commandCardsMaximize();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsMaximizeWords());
    },
  },
  // Share in the card's menu (docs/card-links.md, "The Share panel"): opens the shown card's Share panel. INF-15064
  // gives it ⇧⌘S once Share moved into the ⋯ menu, a key no other command, preset or system key holds.
  "cards.share": {
    get label() {
      return m.commandCardsShare();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [{ key: "s", meta: true, shift: true }],
    get searchWords() {
      return searchWords(m.commandCardsShareWords());
    },
  },
  // What came in from the link (docs/card-links.md, "What came in from the link"): opens the shown card's From the
  // link view; chosen by name.
  "cards.link-input": {
    get label() {
      return m.commandCardsLinkInput();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsLinkInputWords());
    },
  },
  // INF-5167's plan: ⌘F finds words in the shown card, as ⌘F finds in a
  // page; ⇧⌘F stays Find a task. ⌘G and ⇧⌘G step through the matches, as
  // on every Mac app.
  "cards.find": {
    get label() {
      return m.commandCardsFind();
    },
    get searchWords() {
      return searchWords(m.commandCardsFindWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "f", meta: true }],
  },
  "cards.find-next": {
    get label() {
      return m.commandCardsFindNext();
    },
    get searchWords() {
      return searchWords(m.commandCardsFindWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "g", meta: true }],
  },
  "cards.find-previous": {
    get label() {
      return m.commandCardsFindPrevious();
    },
    get searchWords() {
      return searchWords(m.commandCardsFindWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "g", meta: true, shift: true }],
  },
  // INF-8998's plan: Vim's / searches what is in front of the person, the
  // shown card, or the tasks when no card is shown. One key runs one
  // command, so this is its own command, with no key outside Vim and tmux.
  "cards.find-or-task": {
    get label() {
      return m.commandCardsFindOrTask();
    },
    get searchWords() {
      return searchWords(m.commandCardsFindWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
  },
  // Vim's normal-mode cursor in the shown card's body (docs/keyboard.md, "Selecting words by keys").
  "cards.cursor": {
    get label() {
      return m.commandCardsCursor();
    },
    get searchWords() {
      return searchWords(m.commandCardsCursorWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
  },
  // Vim's visual mode in the shown card's body (docs/keyboard.md, "Selecting words by keys").
  "cards.select-words": {
    get label() {
      return m.commandCardsSelectWords();
    },
    get searchWords() {
      return searchWords(m.commandCardsSelectWordsWords());
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
  },
  "cards.next-revision": {
    get label() {
      return m.commandCardsNextRevision();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsNextRevisionWords());
    },
  },
  // Moving between the questions a card's body asks (docs/keyboard.md,
  // "Moving between a card's questions"): the footer's stepper in keys.
  "cards.next-question": {
    get label() {
      return m.commandCardsNextQuestion();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "j", meta: true }],
    get searchWords() {
      return searchWords(m.commandCardsQuestionWords());
    },
  },
  "cards.previous-question": {
    get label() {
      return m.commandCardsPreviousQuestion();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "j", meta: true, shift: true }],
    get searchWords() {
      return searchWords(m.commandCardsQuestionWords());
    },
  },
  "cards.unanswered-question": {
    get label() {
      return m.commandCardsUnansweredQuestion();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsQuestionWords());
    },
  },
  // The shown card's thread folded into the card's foot, or beside it again
  // (docs/card-threads.md, "The shell"): ⌘\ as a sidebar is shown or hidden.
  "cards.point-at": {
    get label() {
      return m.commandCardsPointAt();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "a", meta: true, shift: true }],
    get searchWords() {
      return searchWords(m.commandCardsPointAtWords());
    },
  },
  // The picture viewer's Save to Downloads, on the picture it shows (the
  // design skill's PictureViewer, "The picture's menu"), and the file
  // viewer's, on the file it shows (FileViewer).
  "viewer.save-picture": {
    get label() {
      return m.commandViewerSavePicture();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "s", meta: true }],
    get searchWords() {
      return searchWords(m.commandViewerSavePictureWords());
    },
  },
  "cards.thread": {
    get label() {
      return m.commandCardsThread();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "\\", meta: true }],
    get searchWords() {
      return searchWords(m.commandCardsThreadWords());
    },
  },
  // The shown card's jump down in its thread, while the captain reads above
  // its foot (docs/card-threads.md, "Keeping your place"): chosen by name.
  "cards.thread-new": {
    get label() {
      return m.commandCardsThreadNew();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsThreadNewWords());
    },
  },
  // The shown card's sound strip (docs/card-authoring.md, "Sound clips"):
  // its Play or Pause, chosen by name.
  "cards.sound": {
    get label() {
      return m.commandCardsSound();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsSoundWords());
    },
  },
  // The shown card's camera and microphone (docs/live-prototype-security.md, "Camera and microphone"), chosen by name.
  "cards.capture-allow": {
    get label() {
      return m.commandCardsCaptureAllow();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsCaptureAllowWords());
    },
  },
  "cards.capture-not-now": {
    get label() {
      return m.commandCardsCaptureNotNow();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsCaptureNotNowWords());
    },
  },
  "cards.capture-stop": {
    get label() {
      return m.commandCardsCaptureStop();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "view",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsCaptureStopWords());
    },
  },
  // The shown task card's tabs (docs/task-card-tabs.md): Info, Cards,
  // Activity (INF-2261), the crewmate's session and the browser's pages,
  // and on a card about a task its way to them (INF-358). No key of their
  // own yet: chosen by name.
  "cards.show-info": {
    get label() {
      return m.commandCardsShowInfo();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsShowInfoWords());
    },
  },
  "cards.show-timeline": {
    get label() {
      return m.commandCardsShowTimeline();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsShowTimelineWords());
    },
  },
  "cards.show-cards": {
    get label() {
      return m.commandCardsShowCards();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsShowCardsWords());
    },
  },
  "cards.show-files": {
    get label() {
      return m.commandCardsShowFiles();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsShowFilesWords());
    },
  },
  "cards.show-activity": {
    get label() {
      return m.commandCardsShowActivity();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsShowActivityWords());
    },
  },
  "cards.show-crewmate": {
    get label() {
      return m.commandCardsShowCrewmate();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsShowCrewmateWords());
    },
  },
  "browser.control": {
    get label() {
      return m.commandBrowserControl();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandBrowserControlWords());
    },
  },
  // The shown browser's address field while the captain holds its page
  // (docs/task-browser.md, "Typing an address"): ⌘L stays the way to the
  // main message, so a browser's ⌘L, ⌘V, Enter never sends a link there.
  "browser.address": {
    get label() {
      return m.commandBrowserAddress();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [{ key: "l", meta: true, alt: true }],
    get searchWords() {
      return searchWords(m.commandBrowserAddressWords());
    },
  },
  // From the request docked beside a browser's page back to the page
  // (docs/task-browser.md, "Asking for help"); ⇧⌘L goes the other way, to
  // the request's field. Chosen by name.
  "browser.page": {
    get label() {
      return m.commandBrowserPage();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandBrowserPageWords());
    },
  },
  // From a card docked beside a browser's page to the card itself, where its
  // choices are (docs/task-browser.md, "A card beside the page"). Chosen by
  // name.
  "browser.card": {
    get label() {
      return m.commandBrowserCard();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandBrowserCardWords());
    },
  },
  // The shown task record's Move to a computer (docs/helper.md, "Moving a
  // started task"): opens its picker, which saves nothing until Move.
  "task.move-computer": {
    get label() {
      return m.commandTaskMoveComputer();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandTaskMoveComputerWords());
    },
  },
  // The shown task record's model menu (docs/task-record.md, "The model
  // menu"): opens it, which switches nothing until a pick.
  "task.switch-model": {
    get label() {
      return m.commandTaskSwitchModel();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandTaskSwitchModelWords());
    },
  },
  // The shown task record's Close as done (INF-3169's plan, piece 3): opens
  // its one confirm, which closes nothing until its own Close as done.
  "task.close-done": {
    get label() {
      return m.commandTaskCloseDone();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandTaskCloseDoneWords());
    },
  },
  // The shown task record's Edit tags (docs/task-tags.md): opens its menu
  // of the project's tags, each ticked on or off.
  "task.edit-tags": {
    get label() {
      return m.commandTaskEditTags();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandTaskEditTagsWords());
    },
  },
  "cards.show-browser": {
    get label() {
      return m.commandCardsShowBrowser();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsShowBrowserWords());
    },
  },
  "cards.next-tab": {
    get label() {
      return m.commandCardsNextTab();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsNextTabWords());
    },
  },
  "cards.previous-tab": {
    get label() {
      return m.commandCardsPreviousTab();
    },
    scope: "window",
    runs: "shell",
    repeat: false,
    risk: "navigate",
    keys: [],
    get searchWords() {
      return searchWords(m.commandCardsPreviousTabWords());
    },
  },
} as const satisfies Record<string, KeyboardCommand>;
