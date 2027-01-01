import { PASTED_TEXT_NAME, type SentFile } from "./attachments";
import { noteTexts } from "./cardNotes";
import type { CardMessage } from "./cards";
import { isFeedbackRequest } from "./feedback";
import type { CardIntent } from "./intents";
import type { InvokeChannel, InvokeRequest, invokeContract, ViewInvokeChannel } from "./ipc";
import type { Slot } from "./modelSlots";
import { base64Bytes, isTurnReferencedFile, type TurnFile } from "./pictureSets";
import { SETTINGS_CHANGE_PRESSES } from "./settingsChangePresses";
import type { SteerWords, TaskIntent } from "./taskIntents";
import type { InterruptIntent, SentWords } from "./turnIntents";

/** What a reply's line shows; `pictures` alone, since the first mate's computer names each picture it kept. */
export type ReplyLine = Pick<CardMessage, "text" | "notes" | "answers" | "files"> & {
  pictures?: true;
};

/** A reply under a card, by the line it joins the thread with. */
export type ReplyPress = { kind: "reply"; card: string; line: ReplyLine };

/** The text files a request carries, as its line names them: pasted text by its size, others by name. */
function sentFiles(sent: {
  files?: readonly { text: string; name?: string | undefined }[] | undefined;
  attachedFiles?: readonly TurnFile[] | undefined;
}): SentFile[] {
  return [
    ...(sent.files ?? []).map(({ text, name }) => ({
      name: name ?? PASTED_TEXT_NAME,
      bytes: new TextEncoder().encode(text).length,
      ...(name ? {} : { pasted: true as const }),
    })),
    ...(sent.attachedFiles ?? []).map((file) => ({
      name: file.name,
      bytes: isTurnReferencedFile(file) ? file.bytes : base64Bytes(file.data),
    })),
  ];
}

function replyLine(reply: InvokeRequest<"inf:cards:reply">[1]): ReplyLine {
  if (typeof reply === "string") return { text: reply };
  const files = sentFiles(reply);
  return {
    text: reply.text ?? "",
    ...(reply.notes?.length ? { notes: reply.notes } : {}),
    ...(reply.answers?.length ? { answers: reply.answers } : {}),
    ...(files.length ? { files } : {}),
    ...(reply.images?.length ? { pictures: true } : {}),
  };
}

/** A message to the first mate, by the words its round shows; `replaces` is the one it takes the place of. */
export type SendPress = { kind: "send"; round: SentWords; replaces?: string };

function sendPress(turn: InvokeRequest<"inf:converse">[0]): SendPress {
  if (typeof turn === "string") return { kind: "send", round: { you: turn } };
  const you = turn.text ?? "";
  const files = sentFiles(turn);
  return {
    kind: "send",
    round: { you, ...(files.length ? { files, words: you } : {}) },
    ...(turn.replaces ? { replaces: turn.replaces } : {}),
  };
}

function steerLine(
  text: string,
  more: NonNullable<InvokeRequest<"inf:task:steer">[2]> = {},
): SteerWords {
  const files = sentFiles(more);
  const said = [text.trim(), ...noteTexts(more.notes ?? [])].filter(Boolean).join("\n");
  return { text: said, ...(files.length ? { files, words: said } : {}) };
}

/** A line to a crewmate, by the line it joins the transcript with. */
export type SteerPress = { kind: "steer"; task: string; line: SteerWords };

/**
 * A change to a task as its request names it; the window adds what the request
 * leaves out (`TaskIntent`): a tag's name, a model's and the running model's,
 * and the answer a Done reads away from a task that may stay open.
 */
export type TaskPress =
  | Exclude<TaskIntent, { kind: "tags" | "model" }>
  | { task: string; kind: "tags"; ids: readonly string[] }
  | { task: string; kind: "model"; to: { model?: string; level?: Slot } };

function runPress([task, op]: InvokeRequest<"inf:task:run">): TaskPress | undefined {
  switch (op) {
    case "start-task":
    case "start-anyway":
    case "continue-task":
      return { kind: "start", task, move: op };
    case "answer-done":
    case "dismiss-question":
      return { kind: "finish", task, ending: op };
    case "drop-task":
    case "stop-task":
      return { kind: "drop", task };
    case "queue-task":
      return { kind: "queue", task };
    case "unqueue-task":
      return { kind: "unqueue", task };
    // Start again files a new task, which only the first mate's computer can name, and a card shown is an open.
    case "start-again":
    case "show-card":
      return undefined;
  }
}

/**
 * What a press changes, as its request alone says it: the window fills in the
 * lifecycle and offer of the card it drew (src/renderer/src/app/pressLedger.ts).
 * `action` is the choice's button, and `corner` marks the card's minus, whose
 * close the card's own corner turns into a put aside.
 */
export type ChangePress =
  | (CardIntent & { action?: string; corner?: true })
  | ReplyPress
  | SendPress
  | { kind: "takeBack"; ask: string }
  | { kind: "tryAgain"; ask: string }
  | InterruptIntent
  | SteerPress
  | TaskPress;

/**
 * How a change request ended: the first mate's computer took it, refused it
 * (with nothing changed), or went out of reach before its answer came, so
 * whether it made the change is not known.
 */
export type ChangeOutcome = "accepted" | "refused" | "lost";

/** What the page hears of each change request it makes (primitives/predicted-changes.md). */
export type ChangeEvent =
  /** Told before the request leaves; `press` is what the window draws at once, when its class draws anything. */
  | { phase: "sent"; id: number; channel: InvokeChannel; press?: ChangePress }
  /** Told before the request's own caller hears its answer. */
  | { phase: "settled"; id: number; channel: InvokeChannel; outcome: ChangeOutcome };

/** A change request a window can send. */
export type ViewChangeChannel = {
  [C in ViewInvokeChannel]: (typeof invokeContract)[C]["effect"] extends "change" ? C : never;
}[ViewInvokeChannel];

/** How a window shows one change request from its press until the first mate's computer has it. */
export type PressClass<C extends ViewInvokeChannel = ViewInvokeChannel> =
  /** Drawn at the press as the change done, by the intent table's fold and evidence (./intents.ts). */
  | { shows: "at-press"; press: (...args: InvokeRequest<C>) => ChangePress | undefined }
  /** Drawn at the press over a view its section saves, by its own draw (src/renderer/src/settings/settingSave.ts). */
  | { shows: "at-press"; over: "saved view" }
  /** Only the first mate's computer can say what comes of it, so its control reads as working, within a frame. */
  | { shows: "working"; why: string }
  /** The person changed nothing they are looking at. */
  | { shows: "nothing"; why: string };

/**
 * Every change request a window can send, by its channel, with how the window
 * shows it (primitives/predicted-changes.md). A request that joins the contract
 * joins this table or `pnpm check` refuses it (`unclassedChanges`, which
 * scripts/press-door.ts asks).
 */
// i18n-exempt: each reason is read by the table's check and its readers, never shown
export const CHANGE_PRESSES: { [C in ViewChangeChannel]: PressClass<C> } = {
  "inf:cards:act": {
    shows: "at-press",
    press: (card, action) => ({ kind: "choose", card, action }),
  },
  "inf:cards:minimize": {
    shows: "at-press",
    press: (card, aside) => ({ kind: aside ? "putAside" : "bringBack", card }),
  },
  "inf:cards:close": {
    shows: "at-press",
    press: (card) => ({ kind: "close", card, corner: true }),
  },
  "inf:cards:note-done": { shows: "at-press", press: (card) => ({ kind: "close", card }) },
  "inf:cards:seen-update": {
    shows: "at-press",
    press: (card, lifecycle, update) => ({ kind: "seen", card, lifecycle, update }),
  },
  "inf:cards:reply": {
    shows: "at-press",
    press: (card, words) => ({ kind: "reply", card, line: replyLine(words) }),
  },
  "inf:cards:seen": {
    shows: "nothing",
    why: "An older first mate's sighting of an offer, which no window draws",
  },
  "inf:cards:draft": {
    shows: "nothing",
    why: "The unsent words and picks already stand in the card's own fields",
  },
  "inf:cards:show": {
    shows: "nothing",
    why: "An open: the card it brings forward is the first mate's computer's to say",
  },
  "inf:cards:show-past": {
    shows: "nothing",
    why: "An open: a closed card is read before it can be drawn",
  },
  "inf:cards:open-page": {
    shows: "nothing",
    why: "An open: the task's browser says whether it takes the page",
  },
  "inf:converse": { shows: "at-press", press: (turn) => sendPress(turn) },
  "inf:conversation:take-back": {
    shows: "at-press",
    press: ({ askId }) => ({ kind: "takeBack", ask: askId }),
  },
  "inf:firstmate:interrupt": {
    shows: "at-press",
    press: ({ turnId }) => ({ kind: "interruptTurn", turn: turnId }),
  },
  "inf:firstmate:try-again": {
    shows: "at-press",
    press: ({ askId }) => ({ kind: "tryAgain", ask: askId }),
  },
  "inf:task:steer": {
    shows: "at-press",
    // A feedback line goes to the first mate as a report, so it never joins the transcript.
    press: (task, text, more) =>
      isFeedbackRequest(text) ? undefined : { kind: "steer", task, line: steerLine(text, more) },
  },
  "inf:task:interrupt": { shows: "at-press", press: (task) => ({ kind: "interrupt", task }) },
  "inf:task:run": { shows: "at-press", press: (...request) => runPress(request) },
  "inf:task:close-done": { shows: "at-press", press: (task) => ({ kind: "closeDone", task }) },
  "inf:task:pin": { shows: "at-press", press: (task, on) => ({ kind: "pin", task, on }) },
  "inf:task:tags": { shows: "at-press", press: (task, ids) => ({ kind: "tags", task, ids }) },
  "inf:task:switch-model": {
    shows: "at-press",
    press: (task, to) =>
      to === null || to === "now"
        ? { kind: "modelSwitch", task, now: to === "now" }
        : { kind: "model", task, to },
  },
  "inf:task:switch-effort": {
    shows: "at-press",
    press: (task, to) => ({ kind: "effortSwitch", task, now: to === "now" }),
  },
  "inf:task:move": {
    shows: "working",
    why: "Whether the other computer takes the task, and what it waits for, is the first mate's computer's to say",
  },
  "inf:task:abort": { shows: "nothing", why: "No control in the window sends it" },
  "inf:task:delete": { shows: "nothing", why: "No control in the window sends it" },
  "inf:tasks:opened": {
    shows: "nothing",
    why: "The window's own report that a record was read, which the person never pressed",
  },

  // A shared card's link and what came in from it
  "inf:card-links:show-decision": { shows: "at-press", over: "saved view" },
  "inf:card-links:post-switch": { shows: "at-press", over: "saved view" },
  "inf:card-link-input:remove": { shows: "at-press", over: "saved view" },
  "inf:card-links:create": {
    shows: "working",
    why: "The share service makes the link, and there is none to show until it has",
  },
  "inf:card-links:update": {
    shows: "working",
    why: "Whether the share service took the new copy is its answer's to say",
  },
  "inf:card-links:end": {
    shows: "working",
    why: "A link still open must never read as ended, so only the share service's answer ends it",
  },

  // Calls
  "inf:call:start": {
    shows: "working",
    why: "The call reads as connecting until the voice provider answers",
  },
  "inf:call:end": {
    shows: "working",
    why: "A call on another device shows as on until it is over, so an end that never arrived never looks like one that did",
  },
  "inf:call:audio": { shows: "nothing", why: "The call's own sound, which no one pressed" },
  "inf:call:card": {
    shows: "nothing",
    why: "The window's own word to the call of which card is shown",
  },
  "inf:call:output": { shows: "nothing", why: "A phone's own word of where it plays the voice" },
  "inf:call:moved": {
    shows: "nothing",
    why: "The window's own word of what came of a move the voice asked for",
  },

  // A task's browser
  "inf:browser:input": {
    shows: "working",
    why: "What a page does with a click or a key is the page's own, and its next picture shows it",
  },
  "inf:browser:stop": {
    shows: "working",
    why: "A browser still running must never read as stopped",
  },
  "inf:browser:reopen": {
    shows: "working",
    why: "Whether a browser can be opened is for the computer it runs on",
  },
  "inf:browser:take": {
    shows: "working",
    why: "The crewmate finishes its action before it hands the page over",
  },
  "inf:browser:return": {
    shows: "working",
    why: "The browser says when the crewmate has the page back",
  },
  "inf:browser:ask": {
    shows: "working",
    why: "The page may have taken its question back before the answer reaches it",
  },
  "inf:browser:size": {
    shows: "nothing",
    why: "The window's own word of the room its view gives the page",
  },

  // Panels
  "inf:plugins:invoke": {
    shows: "working",
    why: "Only the panel's own work can say what comes of its button",
  },
  "inf:plugins:integrations": {
    shows: "working",
    why: "Only the connected service can say what comes of the call",
  },
  "inf:plugins:settings:change": {
    shows: "working",
    why: "The first mate's computer checks what the panel was allowed before anything changes",
  },
  "inf:plugins:retry": { shows: "working", why: "The panel's work may fail to start again" },
  "inf:plugins:update": { shows: "working", why: "The panel is built again before it is swapped" },
  "inf:plugins:allow": {
    shows: "working",
    why: "The question it asks comes as a card, which only the first mate's computer puts up",
  },
  "inf:plugins:remove": {
    shows: "working",
    why: "A panel's files leave its computer before it is gone",
  },
  "inf:plugins:ask-firstmate": {
    shows: "working",
    why: "Which task the ask becomes is the first mate's to say",
  },
  "inf:plugins:ask-again": {
    shows: "working",
    why: "What the panel asks for now is read before it is shown",
  },
  "inf:plugins:db": {
    shows: "nothing",
    why: "The panel draws what it keeps itself, and its page is told of each write",
  },
  "inf:plugins:fetch": { shows: "nothing", why: "A panel's own read of a website" },
  "inf:plugins:pressed": {
    shows: "nothing",
    why: "The window's own word that a panel's button or key was used",
  },
  "inf:plugins:personal:mounts": {
    shows: "nothing",
    why: "The window's own word of how each panel's page fared",
  },

  // The window itself
  "inf:window:front": { shows: "nothing", why: "The window's own word that it is in front" },
  "inf:window:someone-here": {
    shows: "nothing",
    why: "The window's own word that someone is at it",
  },

  // A step's terminal
  "inf:terminal:start-step": {
    shows: "working",
    why: "The computer that runs the command says whether it started",
  },
  "inf:terminal:type": {
    shows: "nothing",
    why: "What a typed key shows is the shell's to say",
  },
  "inf:terminal:resize": {
    shows: "nothing",
    why: "The terminal is drawn at the size its computer answers with",
  },
  ...SETTINGS_CHANGE_PRESSES,
};

/**
 * What is wrong with the table, by channel: a change request with no class, and
 * a line for a request that is gone or changes nothing.
 */
export function unclassedChanges(
  changing: readonly string[],
  classed: readonly string[],
): string[] {
  return [
    ...changing.filter((channel) => !classed.includes(channel)),
    ...classed.filter((channel) => !changing.includes(channel)),
  ];
}

/** The press a request makes on a card, when its class draws one there. */
export function pressOf(channel: string, args: readonly unknown[]): ChangePress | undefined {
  const row = CHANGE_PRESSES[channel as ViewChangeChannel] as PressClass | undefined;
  if (row?.shows !== "at-press" || !("press" in row)) return undefined;
  return (row.press as (...args: readonly unknown[]) => ChangePress | undefined)(...args);
}
