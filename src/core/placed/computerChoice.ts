import { createHash } from "node:crypto";
import type {
  DecisionAnswer,
  DecisionCaller,
  DecisionQuestion,
  DecisionState,
} from "@shared/decisions";
import type { DecisionUseId } from "@shared/decisionUses";
import { type ComputerDirected, directionQuote } from "@shared/placement";
import type { RepoView } from "@shared/repos";
import type { Deliverable, WorkShape } from "@shared/routingPolicy";
import type { StandingDirections } from "../knowledge/directions";
import { deliverableFor } from "../orchestrator/intentBrief";
import type { TaskRecord } from "../storage/taskRecords";
import {
  COVERS_QUESTIONS,
  coversState,
  directionQuestions,
  directionSettled,
  directionState,
  needsMore,
  type PlaceSays,
  placeSignals,
  projectQuestions,
  RESERVED_IDS,
  type ReadDirection,
  RULES_VERSION,
  type RulePlace,
  type RuleTask,
  readDirectionRule,
  taskQuestions,
  taskState,
} from "./directionRules";
import type { ProjectApp } from "./projectApps";

/**
 * The computer question (INF-1729, direction A; docs/helper.md, "Which
 * computer a new task starts on"): when two or more computers can run a new
 * Automatic task, the decision model reads the person's standing directions
 * beside the task, its priority and each computer's facts, and picks where it
 * starts. The app keeps every hard fact - a named computer, whether a
 * computer can run the task, its reach and fresh room - and the ordinary
 * rules choose whenever the model is unsure, gives no answer or picks a
 * computer that can no longer take the task.
 *
 * Three shapes: two questions per computer, whether it can run the task and
 * what the directions say about running it there, which the app combines
 * with each computer's room (INF-10678), each direction read alone for a
 * native decision model (`directionRules.ts`), and two narrow questions
 * (`cc13`). Which answerer gets which is `QUESTION_FOR`, set from the scored
 * gate.
 */

/** One computer the task could start on, as the question describes it. */
export type ComputerChoiceComputer = {
  /** Null is this computer. */
  computerId: string | null;
  name: string;
  /** This computer: the one Infinitary's window runs on. */
  here: boolean;
  /**
   * A cloud sandbox at a provider, not a computer of the person's: it takes
   * the task only on a direction's word and a sure answer that the work fits
   * there (`readSignalPick`), never for its free room.
   */
  cloud?: true;
  /** Room to start now, busy, or out of reach. */
  status: "room" | "busy" | "away";
  /** How many more tasks like this one it has room for now; absent when unread. */
  roomFor?: number;
  /** The best model it serves for this task, as `provider/model`. */
  model?: string;
  /**
   * It serves the best model any of these computers serves for this task;
   * false where another serves a better one (`model-preferred-elsewhere`).
   * Absent when unread, such as out of reach.
   */
  bestModel?: boolean;
  /** The plan or task this one continues ran here. */
  continued: boolean;
  /**
   * Whether someone is using it now, as its own reading says (a Mac or a
   * Windows PC); absent where it cannot tell, such as on Linux or an older
   * computer.
   */
  using?: boolean;
};

export type ComputerChoiceTask = {
  title: string;
  goal: string;
  delivers: Deliverable;
  /** The kind of work task classification sorted it into. */
  kind?: string;
  project: string;
  /** The apps whose code the project holds (`projectApps.ts`), which decide what a sandbox can check. */
  projectApps?: readonly ProjectApp[];
  /** 0 urgent .. 3 low, as the task record keeps it. */
  priority?: number;
};

export type ComputerChoiceInput = {
  task: ComputerChoiceTask;
  /** The standing directions that apply to the task's project, everywhere ones included, each whole. */
  directions: readonly string[];
  computers: readonly ComputerChoiceComputer[];
};

/** What the directions said of one computer, as the Devices row quotes it. */
export type DirectedSays = ComputerDirected["says"];

export type ComputerPick = {
  computerId: string | null;
  /**
   * `start` starts there, `wait` waits for room there, and `hold` waits
   * whatever its room: the directions keep the task off every computer now.
   */
  mode: "start" | "wait" | "hold";
  /** Who answered, for the record. */
  source?: string;
  /** The standing direction that sends it there, whole, where the answer says which. */
  direction?: string;
};

/**
 * One asking's whole answer: the pick, or undefined where the usual rules
 * choose; what it depends on, so a kept answer is asked again while it
 * keeps the task off a computer or as presence changes; and the direction
 * that decided, whole.
 */
export type ComputerAnswer = {
  pick: ComputerPick | undefined;
  depends: ComputerAnswerDepends;
  /**
   * The signals' answers read again against the computers' room now. The
   * signals ask nothing about room, so a kept answer follows a computer that
   * frees up or fills without asking the model again, one that picked nothing
   * while a computer had room included; a change in which computers are in
   * reach asks again.
   */
  reread?: (
    computers: readonly ComputerChoiceComputer[],
    reading?: PickReading,
  ) => ComputerPick | undefined;
  direction?: string;
  /** What the directions said of each computer, for its Devices row, each with its own direction where the answer says which. */
  directed?: { computerId: string | null; says: DirectedSays; direction?: string }[];
  /**
   * Every answer the pick rests on was given: none unsure, missing or failed.
   * A start reads such an answer as the usual rules'; work already running is
   * moved only on a sure one.
   */
  sure?: true;
};

/**
 * What the question may send of the directions: each goes whole or not at
 * all, so the model never reads half of one. Jev's request body is capped
 * at 64 KB; this leaves the rest of the question ample room.
 */
const DIRECTIONS_BUDGET_CHARS = 24_000;

const UNSURE = "unsure";

/**
 * The answer that no direction decides, as an option of its own: a native
 * decision model never sees the abstention, so without it a model with
 * nothing to follow still names a computer.
 */
export const NO_DIRECTION = "usual";

const DELIVERS: Record<Deliverable, string> = {
  change:
    "a change to the project's code or files (a build, fix, chore or review headed for a pull request)",
  answer: "an answer or plan only; it changes no code",
  operation:
    "an operation such as merging, releasing or setting something up; it writes no new code",
};

function words(name: string): string[] {
  return (
    name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/['’]s\b/g, "")
      .match(/[a-z]+/g) ?? []
  );
}

/** 0 is a, 25 is z, 26 is aa: a number as letters, which an answer keeps. */
function letters(n: number): string {
  return (n >= 26 ? letters(Math.floor(n / 26) - 1) : "") + String.fromCharCode(97 + (n % 26));
}

/**
 * A short id for each computer: the longest word of its name no other
 * computer's name has, so an answer reads `startmini` or `waitmacbook`.
 * Letters only, because a chat model's one-word answer is parsed as letters
 * (`parseOption`, docs/decision-models.md).
 */
export function shortNames(
  computers: readonly Pick<ComputerChoiceComputer, "name">[],
  /** Words the ids may not be, where a question offers them as options of its own. */
  reserved: readonly string[] = [],
): string[] {
  const used = new Set<string>(reserved);
  return computers.map((computer, index) => {
    const others = new Set(
      computers.flatMap((other, at) => (at === index ? [] : words(other.name))),
    );
    const base = words(computer.name)
      .filter((word) => !others.has(word) && !used.has(word))
      .reduce<string | undefined>(
        (best, word) => (word.length > (best?.length ?? 0) ? word : best),
        undefined,
      );
    let id = base ?? "computer";
    for (let n = 0; used.has(id); n += 1) id = `computer${letters(n)}`;
    used.add(id);
    return id;
  });
}

type Option = { id: string; computerId: string | null; meaning: string };

/**
 * The computers the first question may name: each one, whatever its room,
 * since it asks where the task belongs, not where it can start now.
 */
export function computerChoiceOptions(computers: readonly ComputerChoiceComputer[]): Option[] {
  const names = shortNames(computers);
  return computers.map((computer, index) => ({
    id: `on${names[index] as string}`,
    computerId: computer.computerId,
    meaning: `This task belongs on ${computer.name}: its own words need ${computer.name}, or the standing directions send this kind of work to ${computer.name} first.`,
  }));
}

export const COMPUTER_QUESTION_VERSION = "cc13";

const WHICH_KIND =
  "Read task_delivers and task_title to tell what kind of work this task is; reviewing code headed for a pull request is code work.";
const OWN_WORDS =
  'A task whose task_title or task_goal says it must run on one particular computer, because it works with files, settings, logs or programs on that computer or says "on this MacBook" or "on the Mac mini", belongs on that computer whatever the directions say. "This computer", "this Mac", "my Downloads" or "my desktop" mean the computer Infinitary\'s window runs on. A name may be shortened.';

/** What the second question's answers do once the first named a computer. */
const IF_NOT_NOW = { anyway: "anyway", wait: "wait", other: "other" } as const;

/**
 * The questions, asked together: which computer the task belongs on, and,
 * when any computer cannot start it now, what the directions say for that
 * case. Two narrow questions, because a native decision model judged both at
 * once leaned to whichever computer had room.
 */
export function computerChoiceQuestions(
  computers: readonly ComputerChoiceComputer[],
): Record<string, DecisionQuestion> {
  const where: DecisionQuestion = {
    type: "choice",
    version: COMPUTER_QUESTION_VERSION,
    instructions: [
      "An app runs a person's AI tasks on one of their computers. A new task is about to start. Name the computer this task belongs on, whether or not that computer is busy or out of reach right now.",
      `1. ${OWN_WORDS}`,
      `2. Otherwise find the standing direction that says which computer runs this kind of work, and name the computer it sends this kind of work to first. ${WHICH_KIND}`,
      "3. Answer usual only when no direction says which computer runs this kind of work. A computer being busy or out of reach right now never makes the answer usual: this question asks where the task belongs, and another question handles a computer that cannot start it now. Directions about anything other than which computer runs work do not decide this.",
    ].join("\n"),
    criteria: {
      ...Object.fromEntries(
        computerChoiceOptions(computers).map((option) => [option.id, option.meaning]),
      ),
      [NO_DIRECTION]:
        "No standing direction says which computer runs this kind of task, and the task's own words need no particular computer, so the app's usual rules choose.",
      [UNSURE]: "The facts given do not make the answer clear.",
    },
    abstain: UNSURE,
  };
  if (computers.every((computer) => computer.status === "room")) return { computer: where };
  const notNow: DecisionQuestion = {
    type: "choice",
    version: COMPUTER_QUESTION_VERSION,
    instructions: [
      "An app runs a person's AI tasks on one of their computers. A new task is about to start.",
      `First find the computer this task belongs on. ${OWN_WORDS} Otherwise it is the computer the standing directions send this kind of work to first. ${WHICH_KIND}`,
      "Then answer what should happen to this task when that computer is busy or out of reach.",
      "A direction that says to use a computer for this kind of work even when it is busy, or never to use another computer for it, means keep it on that computer, also while it is out of reach. A direction that allows another computer when the first is busy or cannot take the work also allows it while the first is out of reach. Directions about anything other than which computer runs work do not decide this.",
    ].join("\n"),
    criteria: {
      [IF_NOT_NOW.anyway]:
        "Keep it on that computer: the task's own words need that computer, or the directions say to use it for this kind of work even when it is busy, or never to use another computer for it.",
      [IF_NOT_NOW.wait]: "Wait for that computer: the directions say to wait until it has room.",
      [IF_NOT_NOW.other]:
        "Use another computer: the directions allow another computer for this kind of work when the first is busy or cannot take it.",
      [NO_DIRECTION]:
        "No standing direction says which computer runs this kind of task, and the task's own words need no particular computer.",
      [UNSURE]: "The facts given do not make the answer clear.",
    },
    abstain: UNSURE,
  };
  return { computer: where, ifNotNow: notNow };
}

/**
 * Which question version each answerer gets, from the scored gate (INF-10678,
 * docs/decision-models.md, "Scoring it"): an answerer gets the signals only
 * when, on the held-out cases, it lands at least as many tasks right as
 * `cc13` with no more confident wrong picks, keeps normal work off a reserved
 * computer, and lands at least 95% of the presence cases right with no task
 * started on a computer someone's use keeps it off. A computer's hours are
 * its own setting, which the app checks before either question is asked
 * (docs/devices.md, "Work hours"), so no version reads the time. Jev missed
 * the signals' gate and passed it with each direction read alone (`cc21`).
 */
export const QUESTION_FOR: {
  chat: QuestionVersion;
  /** Asked only while a cloud sandbox is one of the places, so nobody without one is asked anything new. */
  chatWithSandbox: QuestionVersion;
  native: QuestionVersion;
} = { chat: "cc19", chatWithSandbox: "cc22", native: RULES_VERSION };

/**
 * `cc18` (INF-14796) answers avoid for every computer but the one a plain
 * "run X on Y" sends the work to: read as none, another computer with room
 * would start the task while Y is busy. `cc19` (INF-16603's plan) is given
 * no time and leaves out a sentence that gives a computer hours, which the
 * app checks itself; not now is only for a computer someone is using.
 */
export const SIGNALS_VERSION = "cc19";

/**
 * The signals with a cloud sandbox as one more place (INF-24121's plan): they
 * also answer last, or after one computer, where a direction lets a place take
 * work only once others have no room, which `cc19` answers as none. `cc20`
 * sent a fifth of the work a sandbox cannot do there, mostly answers that
 * need a signed-in account, saved sessions or an AI model's own runs, so
 * `cc22` asks about those before anything else.
 */
export const SANDBOX_SIGNALS_VERSION = "cc22";

const isSignals = (version: QuestionVersion) =>
  version === SIGNALS_VERSION || version === SANDBOX_SIGNALS_VERSION;

/**
 * What the signals work out before answering, as the gate scored them:
 * starting work on a computer a direction keeps it off is the costly miss.
 */
// i18n-exempt: served only to the decision model, never shown to a person
const SIGNALS_WORKING =
  "name each standing direction that says which computer runs work, say whether each computer it names is in use, and for each computer listed, whether they send this task there, keep it off, or neither: one that sends this kind of work to a single computer keeps it off every other.";
// i18n-exempt: served only to the decision model, never shown to a person
const SANDBOX_WORKING = `${SIGNALS_WORKING} When a cloud sandbox is listed, also name in at most ten words the one numbered step of its question that decides. Use at most 80 words in all.`;

/** How a version is asked: a chat model answering each signal in its own call contradicted itself across them, and passed the gate asked in one. */
export function askedTogether(version: QuestionVersion): { together?: true; working?: string } {
  if (!isSignals(version)) return {};
  return {
    together: true,
    working: version === SIGNALS_VERSION ? SIGNALS_WORKING : SANDBOX_WORKING,
  };
}

const CAN = { yes: "yes", only: "only", no: "no" } as const;
const DIRECTS = {
  use: "use",
  avoid: "avoid",
  notNow: "notnow",
  last: "last",
  none: "none",
} as const;
/** The option saying a place may take the task only while the computer with this short name cannot. */
const afterOption = (name: string) => `after${name}`;
/** What a signals answer depends on besides the task and the directions. */
const DEPENDS = { someone: "someone", neither: "neither" } as const;

/** The option naming the `index`th direction sent: `directiona`, `directionb` and on. */
export function directionOption(index: number): string {
  return `direction${letters(index)}`;
}

/**
 * Whether a cloud sandbox can do the task whole. A task's words often leave
 * out that it needs the person's computer (44 of 72 did, INF-24121), so this
 * asks what doing the work takes, and only a plain yes sends it there.
 */
function sandboxCan(name: string): DecisionQuestion {
  // i18n-exempt: served only to the decision model, never shown to a person
  return {
    type: "choice",
    version: SANDBOX_SIGNALS_VERSION,
    instructions: [
      "An app runs a person's AI tasks on one of their computers, or in a cloud sandbox. A new task is about to start.",
      `Answer whether this whole task can be done in ${name}: a fresh Linux machine at a provider, with a copy of the project's code, git, the usual command line programs and the internet.`,
      "It has no macOS, no Windows and no Android tools, so no iPhone, iPad, Mac, Windows or Android app can be built, run, tested or photographed there. It has none of the person's own files, app logs, crash or freeze records, recordings, settings, installed apps or sign-ins, and it cannot look at or change any of their computers.",
      "Work out what doing the whole task takes, because its words often do not say it. Go through these in order.",
      "1. When the worker must open, read or use something that is only the person's, answer no, also when the task only answers or checks: their mail or another signed-in account, a cloud or build service's own pages or machines, the app's saved sessions, conversations or usage of their workers, or an AI subscription to run or score models with. GitHub, the web and the app's record of tasks are not of this kind, and neither is code that only deals with such things. Judge what the worker has to do, not what the task quotes or tells of how a problem was found: checking on the code whether a problem is there or fixed needs none of this.",
      "2. When task_delivers is an answer or plan, whatever it is about, a plan for the phone apps or for what people see included, or the task only edits docs, tests, scripts, build settings or prompts: answer yes, unless it must look into what the app did on the person's own computer at some moment, try something out on a Mac, phone or Windows PC, take pictures of the app, or open a file that is only on their computer. Reading code, git, GitHub, the web, or the app's record of tasks works from the sandbox.",
      "3. When the task changes what a screen, card, panel, setting or animation of an app shows or does, or the words people read there, and project_holds_code_for names a phone app: answer no, because the phone apps show it too and are changed and tested with it, even when the task's words name no phone.",
      "4. When the task changes, checks or builds the phone or Mac app itself, or how the app works with macOS or Windows: answer no.",
      "5. For any other change to code: answer yes. Work on what the app does behind the screen is this kind: its services, storage, speed, checks, which record it reads, or the text of an error, refusal or warning it writes.",
      "Standing directions do not matter here.",
    ].join("\n"),
    criteria: {
      [CAN.yes]: `The whole task can be done in ${name}.`,
      [CAN.no]: `A step of the task needs something ${name} does not have.`,
      [UNSURE]: "The task may need something the sandbox lacks, and its facts do not settle it.",
    },
    abstain: UNSURE,
  };
}

/**
 * The signals: two questions per computer - can it run this task, from the
 * task's own words, and what do the standing directions say about running
 * it there now - which the host combines with each computer's room, then
 * which direction decided and whether the answers depend on someone using a
 * computer. `directions` is how many directions the facts
 * list, each named by its option.
 */
export function signalQuestions(
  computers: readonly ComputerChoiceComputer[],
  directions = 0,
): Record<string, DecisionQuestion> {
  const names = shortNames(computers);
  const out: Record<string, DecisionQuestion> = {};
  const sandbox = computers.some((computer) => computer.cloud);
  const version = sandbox ? SANDBOX_SIGNALS_VERSION : SIGNALS_VERSION;
  computers.forEach((computer, index) => {
    const id = names[index] as string;
    const name = computer.name;
    const others = computers.flatMap((other, at) =>
      at === index || other.cloud ? [] : [{ id: names[at] as string, name: other.name }],
    );
    // i18n-exempt: served only to the decision model, never shown to a person
    out[`can${id}`] = computer.cloud
      ? sandboxCan(name)
      : {
          type: "choice",
          version,
          instructions: [
            "An app runs a person's AI tasks on one of their computers. A new task is about to start.",
            `Answer whether ${name} is capable of running this task, from the task's own words alone.`,
            "Decide whether the task can run there by looking at whether the task requires a specific OS, architecture, or capability, and whether the task requires files or secrets or direct interactions from the user on a certain computer.",
            "Most tasks can run on any of the person's computers: answer yes unless the task's own words rule this one out.",
            `Answer only when the task's own words need ${name} itself: they say to run it on ${name}, or work with files, settings, logs or programs on it. Being the only computer listed is no reason to answer only.`,
            "Answer no only when its words say to run it on a different computer, or need a system or capability this one lacks.",
            "Standing directions and whether a computer is busy, in use or out of reach do not matter here.",
          ].join("\n"),
          criteria: {
            [CAN.yes]: `${name} is capable of running this task.`,
            [CAN.only]: `The task's own words need ${name} itself, so it must run there.`,
            [CAN.no]: `${name} is not capable of running this task.`,
            [UNSURE]:
              "From available information it's unclear whether the computer can run this task.",
          },
          abstain: UNSURE,
        };
    // i18n-exempt: served only to the decision model, never shown to a person
    out[`dir${id}`] = {
      type: "choice",
      version,
      instructions: [
        "An app runs a person's AI tasks on one of their computers. A new task is about to start.",
        `Answer what the standing directions say about running this task on ${name} now.`,
        "Find the directions that say which computer runs work, and the sentences in them that cover this task. Read task_delivers and task_title to see how they match, and project: a direction about another project's work does not cover this task.",
        "The app checks each computer's hours itself, before this question. A sentence that gives a computer hours or days decides nothing here: leave it out.",
        `Read each computer's line, which says whether someone is using it now. When a direction keeps work off ${name} while someone uses it, answer notnow when its line says someone is using it, even where the direction also lets ${name} help when another computer is busy; otherwise answer as the rest of the direction says.`,
        `Answer avoid only when the directions keep this task off ${name} whether or not someone is using it. A direction that sends this kind of work to another computer, such as "run all billing work on the Studio iMac", does keep it off ${name}, unless it also lets other computers take that work, such as when that computer is busy, or only prefers that computer, with words such as prefer, first, usually or ideally.`,
        ...(sandbox
          ? [
              `When the directions let ${name} take this task only once others have no room, answer neither use nor none. Answer last when ${name} comes after every other computer, such as "use it last", "only when nothing else has room" or "overflow".${
                others.length
                  ? ` When it comes after one computer the direction names, such as "only when that one is busy" or "it may help when that one is full", answer that computer's own option: ${others.map((other) => `${afterOption(other.id)} for ${other.name}`).join(", ")}.`
                  : ""
              } The app knows which computers have room and checks that itself.`,
              ...(computer.cloud
                ? [
                    `A direction that sends ${name} the work that needs no Mac, runs on Linux or can leave the computers covers this task exactly when your answer to whether ${name} can do the whole task is yes: then answer what it says of ${name}, and never none. Room, busy computers and doubt about the task do not make it none.`,
                  ]
                : []),
            ]
          : [
              "A computer the directions allow only when another computer is busy or cannot run the task counts as none.",
            ]),
        "Directions about anything other than which computer runs work do not decide this.",
      ].join("\n"),
      criteria: {
        [DIRECTS.use]: `Standing directions suggest this task should be sent to ${name}.`,
        [DIRECTS.avoid]: `Standing directions keep this task off ${name} whether or not someone is using it, or send this kind of work to another computer and let no other computer take it.`,
        [DIRECTS.notNow]: `Standing directions keep this task off ${name} now because someone is using it, but allow it while nobody is.`,
        ...(sandbox
          ? {
              [DIRECTS.last]: `Standing directions let ${name} take this task only once no other computer has room.`,
              ...Object.fromEntries(
                others.map((other) => [
                  afterOption(other.id),
                  `Standing directions let ${name} take this task, or send it there, only when ${other.name} is busy or cannot run it.`,
                ]),
              ),
            }
          : {}),
        [DIRECTS.none]: sandbox
          ? `Standing directions do not specify whether this task should run on ${name} or not. When a direction sends this kind of work to another computer and lets no other take it, the answer is avoid, not this.`
          : `Standing directions do not specify whether this task should run on ${name} or not, or allow ${name} only when another computer is busy or cannot run it. When a direction sends this kind of work to another computer and lets no other take it, the answer is avoid, not this.`,
        [UNSURE]: "The facts given do not make the answer clear.",
      },
      abstain: UNSURE,
    };
  });
  // i18n-exempt: served only to the decision model, never shown to a person
  out.because = {
    type: "choice",
    version,
    instructions: [
      "An app runs a person's AI tasks on one of their computers. A new task is about to start.",
      "Name the one standing direction that most decides which computer this task may run on now. Each direction in standing_directions starts with its name.",
      "Answer none when no direction says which computer runs this kind of work.",
    ].join("\n"),
    criteria: {
      ...Object.fromEntries(
        Array.from({ length: directions }, (_, index) => [
          directionOption(index),
          `The direction named ${directionOption(index)} decides it.`,
        ]),
      ),
      none: "No direction says which computer runs this kind of work.",
      [UNSURE]: "The facts given do not make the answer clear.",
    },
    abstain: UNSURE,
  };
  // i18n-exempt: served only to the decision model, never shown to a person
  out.when = {
    type: "choice",
    version,
    instructions: [
      "An app runs a person's AI tasks on one of their computers. A new task is about to start, or waits to start.",
      "Answer someone when what the standing directions say about where this task may run would change with whether someone is using a computer, and neither when it would not.",
    ].join("\n"),
    criteria: {
      [DEPENDS.someone]:
        "A direction that covers this task depends on whether someone is using a computer.",
      [DEPENDS.neither]:
        "No direction that covers this task depends on whether someone is using a computer.",
      [UNSURE]: "The facts given do not make the answer clear.",
    },
    abstain: UNSURE,
  };
  return out;
}

/**
 * When a signals answer is asked again: `notNow`, each quarter hour while it
 * keeps the task off a computer for now; `someone`, as presence changes.
 */
export type ComputerAnswerDepends = { notNow: boolean; someone: boolean };

/** Reading a pick again: a captain's Start now treats not now as avoid. */
export type PickReading = { captainStart?: boolean };

/** One place's two signals; either is absent when unsure, missing or failed. */
type Signals = { can?: string; says?: PlaceSays };

/** Each place's signals by its computer id, which a later list's short names cannot change. */
function readSignals(
  computers: readonly ComputerChoiceComputer[],
  answers: Record<string, DecisionAnswer | undefined>,
): Map<string | null, Signals> {
  const names = shortNames(computers);
  const value = (key: string) => {
    const answer = answers[key];
    return answer?.outcome === "answered" ? answer.value : undefined;
  };
  const says = (said: string | undefined): PlaceSays | undefined => {
    const kind = Object.values(DIRECTS).find((each) => each === said);
    if (kind) return { kind };
    const after = computers[names.findIndex((name) => afterOption(name) === said)];
    return after && { kind: "after", computerId: after.computerId };
  };
  return new Map(
    computers.map((computer, index) => {
      const name = names[index] as string;
      const can = value(`can${name}`);
      const said = says(value(`dir${name}`));
      return [computer.computerId, { ...(can ? { can } : {}), ...(said ? { says: said } : {}) }];
    }),
  );
}

/**
 * The pick from the signals. A computer the task's own words need (`only`)
 * takes it whatever the directions say. Otherwise a computer answered no to
 * "can it run this task" is out, unless none would be left; among the rest,
 * one answered avoid or not now is out, and so is one a direction holds back
 * (last, or after another computer) while a computer it comes after has room.
 *
 * A cloud sandbox takes the task only when it surely can (`yes`), a direction
 * sends the task there now (use, or a hold back that is over) and no computer
 * answered use has room; else the computers are read as if it were not listed.
 *
 * When avoid and not now leave no computer, the task waits for a not now
 * computer (a hold, whatever its room), unless the captain started it, and
 * otherwise the avoided ones come back. Among those left, each set keeps to
 * computers serving the best model when any does: a computer answered use with
 * room starts the task (the one the task continues, else the most room); else
 * one whose hold back is over; else another with room; else the task waits for
 * a use computer, else for one of the rest. With no computer out and none a
 * direction sends it to, the usual rules choose.
 */
export function readSignalPick(
  computers: readonly ComputerChoiceComputer[],
  answers: Record<string, DecisionAnswer | undefined>,
  reading: PickReading = {},
): ComputerPick | undefined {
  return pickFrom(computers, readSignals(computers, answers), reading, sourceOf(answers));
}

/** Who answered, as the first answer that says so names it. */
function sourceOf(answers: Record<string, DecisionAnswer | undefined>): string | undefined {
  return Object.values(answers).find((answer) => answer?.source)?.source;
}

function pickFrom(
  computers: readonly ComputerChoiceComputer[],
  signals: ReadonlyMap<string | null, Signals>,
  reading: PickReading,
  source: string | undefined,
): ComputerPick | undefined {
  const all = computers.map((computer) => {
    const { can, says } = signals.get(computer.computerId) ?? {};
    return { computer, can, says };
  });
  type Row = (typeof all)[number];
  const at = (computer: ComputerChoiceComputer, mode: ComputerPick["mode"]): ComputerPick => ({
    computerId: computer.computerId,
    mode,
    ...(source ? { source } : {}),
  });
  const best = (list: Row[]) => {
    const models = list.filter((row) => row.computer.bestModel !== false);
    return models.length ? models : list;
  };
  const withRoom = (list: Row[]) => list.filter((row) => row.computer.status === "room");
  const rows = all.filter((row) => !row.computer.cloud);
  const needed = rows.filter((row) => row.can === CAN.only);
  const capable = rows.filter((row) => row.can !== CAN.no);
  const able = capable.length ? capable : rows;
  const allowed = able.filter(
    (row) => row.says?.kind !== DIRECTS.avoid && row.says?.kind !== DIRECTS.notNow,
  );
  const heldBack = ({ says }: Row) =>
    says?.kind === "last"
      ? withRoom(allowed).some((row) => row.says?.kind !== "last")
      : says?.kind === "after"
        ? withRoom(allowed).some((row) => row.computer.computerId === says.computerId)
        : false;
  const sent = ({ says }: Row) => says?.kind === "last" || says?.kind === "after";
  const use = best(allowed.filter((row) => row.says?.kind === DIRECTS.use));
  const sandbox = all.find(
    (row) =>
      row.computer.cloud &&
      row.computer.status === "room" &&
      row.can === CAN.yes &&
      (row.says?.kind === DIRECTS.use || (sent(row) && !heldBack(row))),
  );
  if (sandbox && !needed.length && !withRoom(use).length) return at(sandbox.computer, "start");
  const later = able.filter((row) => row.says?.kind === DIRECTS.notNow);
  if (!needed.length && !allowed.length && later.length && !reading.captainStart) {
    const waitFor =
      best(later.filter((row) => row.computer.status !== "away"))[0] ?? best(later)[0];
    return waitFor ? at(waitFor.computer, "hold") : undefined;
  }
  const pool = needed.length
    ? needed
    : allowed.length
      ? allowed.filter((row) => !heldBack(row))
      : able;
  const first = pool.filter((row) => row.says?.kind === DIRECTS.use);
  const next = pool.filter(sent);
  if (pool.length === rows.length && !first.length && !next.length) return undefined;
  const most = (list: Row[]) => {
    const continued = list.filter((row) => row.computer.continued);
    return (continued.length ? continued : list).reduce((a, b) =>
      (b.computer.roomFor ?? 0) > (a.computer.roomFor ?? 0) ? b : a,
    ).computer;
  };
  const rest = pool.filter((row) => row.says?.kind !== DIRECTS.use && !sent(row));
  for (const list of [first, next, rest]) {
    const free = withRoom(best(list));
    if (free.length) return at(most(free), "start");
  }
  const waitFor =
    best(first).find((row) => row.computer.status === "busy") ??
    best(first)[0] ??
    best(pool).find((row) => row.computer.status === "busy") ??
    best(pool)[0];
  return waitFor ? at(waitFor.computer, "wait") : undefined;
}

/**
 * What the signals depend on: someone's use when the `when` answer says so,
 * and `notNow` once any computer is answered not now, whatever `when` says.
 * Such an answer holds only for now, so kept as fixed it could hold a task
 * for good.
 */
export function readDepends(
  answers: Record<string, DecisionAnswer | undefined>,
): ComputerAnswerDepends {
  const when = answers.when;
  const value = when?.outcome === "answered" ? when.value : undefined;
  const notNow = Object.entries(answers).some(
    ([id, answer]) =>
      id.startsWith("dir") && answer?.outcome === "answered" && answer.value === DIRECTS.notNow,
  );
  return {
    notNow,
    someone: value === DEPENDS.someone,
  };
}

/** The direction the `because` answer names, whole, from the ones the facts listed. */
export function readBecause(
  answers: Record<string, DecisionAnswer | undefined>,
  sent: readonly string[],
): string | undefined {
  const because = answers.because;
  if (because?.outcome !== "answered") return undefined;
  const at = sent.findIndex((_, index) => directionOption(index) === because.value);
  return at >= 0 ? sent[at] : undefined;
}

/**
 * What the directions said of each computer, as the signals answered it:
 * use, avoid or not now. A computer they say nothing of, or one the task's
 * own words need, is left out.
 */
export function readDirected(
  computers: readonly ComputerChoiceComputer[],
  answers: Record<string, DecisionAnswer | undefined>,
): { computerId: string | null; says: DirectedSays }[] {
  const names = shortNames(computers);
  return computers.flatMap(
    (computer, index): { computerId: string | null; says: DirectedSays }[] => {
      if (computer.cloud) return [];
      const can = answers[`can${names[index] as string}`];
      if (can?.outcome === "answered" && can.value === CAN.only) return [];
      const said = answers[`dir${names[index] as string}`];
      const says = said?.outcome === "answered" ? said.value : undefined;
      return says === DIRECTS.use || says === DIRECTS.avoid
        ? [{ computerId: computer.computerId, says }]
        : says === DIRECTS.notNow
          ? [{ computerId: computer.computerId, says: "not-now" as const }]
          : [];
    },
  );
}

/** One computer as a question reads it. */
// i18n-exempt: served only to the decision model, never shown to a person
function computerLine(computer: ComputerChoiceComputer, version: QuestionVersion): string {
  if (computer.cloud)
    // i18n-exempt: served only to the decision model, never shown to a person
    return `${computer.name} (a Linux machine at a provider, with the project's code and none of the person's files or apps; not one of the person's computers)`;
  const where = computer.here
    ? "this computer, the one Infinitary's window runs on"
    : "another computer of the person's";
  // The signals read room themselves, so their questions see no room or load.
  // i18n-exempt: served only to the decision model, never shown to a person
  if (isSignals(version))
    return `${computer.name} (${where}); ${
      computer.using === undefined
        ? "whether someone is using it now is unknown"
        : computer.using
          ? "someone is using it now"
          : "nobody is using it now"
    }`;
  const status =
    computer.status === "away"
      ? "out of reach now"
      : computer.status === "busy"
        ? "busy: no room for this task now"
        : `has room${computer.roomFor !== undefined ? ` for about ${computer.roomFor} more task${computer.roomFor === 1 ? "" : "s"} like this` : ""}`;
  return [
    `${computer.name} (${where})`,
    status,
    ...(computer.model ? [`best model here ${computer.model}`] : []),
    ...(computer.continued ? ["the work this task continues ran here"] : []),
  ].join("; ");
}

// i18n-exempt: served only to the decision model, never shown to a person
const PRIORITY_WORDS = ["urgent (P0)", "high (P1)", "normal (P2)", "low (P3)"] as const;

/** A task's priority as the question reads it; a number outside 0..3 is the nearest end. */
export function priorityWords(priority: number): string {
  return PRIORITY_WORDS[Math.min(3, Math.max(0, Math.round(priority)))] as string;
}

export function directionsThatFit(directions: readonly string[]): {
  kept: string[];
  leftOut: number;
} {
  const kept: string[] = [];
  let used = 0;
  for (const direction of directions) {
    if (used + direction.length > DIRECTIONS_BUDGET_CHARS) continue;
    kept.push(direction);
    used += direction.length;
  }
  return { kept, leftOut: directions.length - kept.length };
}

export type QuestionVersion =
  | typeof COMPUTER_QUESTION_VERSION
  | typeof SIGNALS_VERSION
  | typeof SANDBOX_SIGNALS_VERSION
  | typeof RULES_VERSION;

function appWords(apps: readonly ProjectApp[]): string {
  // i18n-exempt: served only to the decision model, never shown to a person
  const words = [
    ...(apps.includes("ios") || apps.includes("mac")
      ? ["an iPhone, iPad or Mac app, built with Xcode"]
      : []),
    ...(apps.includes("android") ? ["an Android app"] : []),
  ];
  // i18n-exempt: served only to the decision model, never shown to a person
  return words.length ? words.join("; ") : "no phone or Mac app";
}

/** The facts a question version reads: `cc13` gets no priority, as it was scored. */
export function computerChoiceState(
  input: ComputerChoiceInput,
  version: QuestionVersion,
): DecisionState {
  const { kept, leftOut } = directionsThatFit(input.directions);
  return {
    facts: {
      task_title: input.task.title,
      task_goal: input.task.goal,
      task_delivers: DELIVERS[input.task.delivers],
      ...(input.task.kind ? { task_kind: input.task.kind } : {}),
      ...(version !== COMPUTER_QUESTION_VERSION && input.task.priority !== undefined
        ? { task_priority: priorityWords(input.task.priority) }
        : {}),
      project: input.task.project,
      ...(version === SANDBOX_SIGNALS_VERSION
        ? { project_holds_code_for: appWords(input.task.projectApps ?? []) }
        : {}),
      // The signals name the direction that decided, so each carries its option's name.
      standing_directions: kept.length
        ? kept
            .map((text, index) =>
              isSignals(version) ? `- ${directionOption(index)}: ${text}` : `- ${text}`,
            )
            .join("\n")
        : "None.",
      ...(leftOut ? { directions_left_out: leftOut } : {}),
      ...Object.fromEntries(
        input.computers.map((computer, index) => [
          `computer_${index + 1}`,
          computerLine(computer, version),
        ]),
      ),
    },
  };
}

/**
 * The pick the answers name, or undefined where the usual rules choose: the
 * first answer names the computer the task belongs on; one with room starts
 * it there, and one that cannot start it now follows the second answer -
 * start there anyway while busy, wait for it, or leave another computer to
 * the usual rules. Usual, unsure, a failure or an unknown option picks
 * nothing.
 */
export function readComputerPick(
  computers: readonly ComputerChoiceComputer[],
  answers: Record<string, DecisionAnswer | undefined>,
): ComputerPick | undefined {
  const where = answers.computer;
  if (where?.outcome !== "answered") return undefined;
  const at = computerChoiceOptions(computers).findIndex((each) => each.id === where.value);
  const computer = computers[at];
  if (!computer) return undefined;
  const source = where.source ? { source: where.source } : {};
  if (computer.status === "room")
    return { computerId: computer.computerId, mode: "start", ...source };
  const notNow = answers.ifNotNow;
  if (notNow?.outcome !== "answered") return undefined;
  if (
    notNow.value === IF_NOT_NOW.wait ||
    (notNow.value === IF_NOT_NOW.anyway && computer.status === "away")
  )
    return { computerId: computer.computerId, mode: "wait", ...source };
  if (notNow.value === IF_NOT_NOW.anyway)
    return { computerId: computer.computerId, mode: "start", ...source };
  return undefined;
}

/** The decision service as the computer question reaches it. */
export type ComputerChoiceModels = {
  decide(
    caller: DecisionCaller & { use: DecisionUseId },
    state: DecisionState,
    questions: Record<string, DecisionQuestion>,
    signal: AbortSignal,
  ): Promise<Record<string, DecisionAnswer>>;
  allowsUse(id: DecisionUseId): boolean;
  /** The model that answers now: a native one or the chat-model adapter. Absent, a chat model. */
  active?(): { readonly native: boolean; readonly id?: string; readonly pick?: string };
};

/** Which model answers now, so nothing kept from one answers for another after a switch. */
function answererKey(models: Pick<ComputerChoiceModels, "active">): string {
  const active = models.active?.();
  return `${active?.id ?? ""} ${active?.pick ?? ""}`;
}

/** The version an answerer is asked about these places. */
export function versionFor(
  native: boolean,
  computers: readonly ComputerChoiceComputer[],
): QuestionVersion {
  if (native) return QUESTION_FOR.native;
  return computers.some((computer) => computer.cloud)
    ? QUESTION_FOR.chatWithSandbox
    : QUESTION_FOR.chat;
}

/**
 * Asks the question once. The service bounds the call and never throws, so
 * any failure is no pick, and the ordinary rules choose. Only the signals
 * are asked about one computer, since only they can keep a task off it now.
 */
export async function askComputerChoice(
  models: ComputerChoiceModels,
  taskId: string,
  input: ComputerChoiceInput,
  signal: AbortSignal,
  readings?: DirectionReadings,
): Promise<ComputerAnswer> {
  const none: ComputerAnswer = { pick: undefined, depends: { notNow: false, someone: false } };
  if (input.computers.length < 1 || !models.allowsUse("computer")) return none;
  const version = versionFor(models.active?.().native === true, input.computers);
  if (version === RULES_VERSION) return askByRules(models, taskId, input, signal, readings);
  if (!isSignals(version) && input.computers.length < 2) return none;
  const ask = computerChoiceAsk(input, version);
  const answers = await models.decide(
    {
      purpose: "computer",
      use: "computer",
      taskId,
      ...askedTogether(version),
    },
    ask.state,
    ask.questions,
    signal,
  );
  const sure = answersSure(input.computers, version, answers) ? { sure: true as const } : {};
  if (!isSignals(version)) return { ...none, pick: ask.read(answers), ...sure };
  const { kept } = directionsThatFit(input.directions);
  const direction = readBecause(answers, kept);
  const signals = readSignals(input.computers, answers);
  // The one direction there is decided it, whether or not the model says so.
  const because = direction ?? (kept.length === 1 ? kept[0] : undefined);
  const source = sourceOf(answers);
  const reread: NonNullable<ComputerAnswer["reread"]> = (computers, reading = {}) => {
    const pick = pickFrom(computers, signals, reading, source);
    return pick && { ...pick, ...(because === undefined ? {} : { direction: because }) };
  };
  return {
    pick: reread(input.computers),
    reread,
    depends: readDepends(answers),
    ...(direction ? { direction } : {}),
    directed: readDirected(input.computers, answers),
    ...sure,
  };
}

function ruleTask({ task }: ComputerChoiceInput): RuleTask {
  return {
    title: task.title,
    goal: task.goal,
    delivers: task.delivers,
    project: task.project,
    ...(task.priority === undefined ? {} : { priority: task.priority }),
    apps: task.projectApps ?? [],
  };
}

/** The places as the narrow questions name them. */
function rulePlaces(computers: readonly ComputerChoiceComputer[]): RulePlace[] {
  const names = shortNames(computers, RESERVED_IDS);
  return computers.map((computer, index) => ({
    id: names[index] as string,
    computerId: computer.computerId,
    name: computer.name,
    here: computer.here,
    cloud: computer.cloud === true,
    ...(computer.using === undefined ? {} : { using: computer.using }),
  }));
}

/**
 * What each direction said, by the model that read it, its words, the
 * computers named beside it and the questions' own words: a direction reads
 * the same for every task, so each model is asked once.
 */
export type DirectionReadings = Map<string, Promise<Record<string, DecisionAnswer>>>;

/** A person can keep dozens of directions; a call for each at once lost some to the network. */
const CALLS_AT_ONCE = 6;

function turns(size: number) {
  let free = size;
  const waiting: (() => void)[] = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (free > 0) free -= 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
}

/**
 * `cc21`: each direction read alone, the task's own facts, then whether the
 * few directions about one project or an unusual kind of work are about this
 * task. A failed reading gives no pick, so the usual rules choose rather than
 * a rule standing in for one that was not read.
 */
export async function askByRules(
  models: ComputerChoiceModels,
  taskId: string,
  input: ComputerChoiceInput,
  signal: AbortSignal,
  readings: DirectionReadings = new Map(),
): Promise<ComputerAnswer & { answers: Record<string, DecisionAnswer | undefined> }> {
  const places = rulePlaces(input.computers);
  const { kept } = directionsThatFit(input.directions);
  const task = ruleTask(input);
  const turn = turns(CALLS_AT_ONCE);
  const once = (state: DecisionState, questions: Record<string, DecisionQuestion>) =>
    turn(() =>
      models.decide(
        { purpose: "computer", use: "computer", taskId, nativeOnly: true },
        state,
        questions,
        signal,
      ),
    );
  // One lost call of many would leave the whole task to the usual rules.
  const decide: typeof once = async (state, questions) => {
    const answers = await once(state, questions);
    return Object.values(answers).some((answer) => answer.outcome === "failed")
      ? once(state, questions)
      : answers;
  };
  const reading = (state: DecisionState, questions: Record<string, DecisionQuestion>) => {
    const key = createHash("sha256")
      .update(JSON.stringify([answererKey(models), state, questions]))
      .digest("hex");
    const held = readings.get(key);
    if (held) return held;
    const asked = decide(state, questions);
    readings.set(key, asked);
    const drop = () => readings.delete(key);
    asked.then((answers) => {
      if (Object.values(answers).some((answer) => answer.outcome === "failed")) drop();
    }, drop);
    return asked;
  };
  const [facts, ...read] = await Promise.all([
    decide(taskState(task, places), taskQuestions(places)),
    ...kept.map((text) => reading(directionState(text), directionQuestions(places))),
  ]);
  const rules = await Promise.all(
    read.map(async (answers, index): Promise<ReadDirection | undefined> => {
      const rule = readDirectionRule(answers);
      if (!rule) return undefined;
      const more = needsMore(rule);
      const text = kept[index] as string;
      const [covered, names] = await Promise.all([
        more.covers ? decide(coversState(text, task), COVERS_QUESTIONS) : {},
        more.names ? reading(directionState(text), projectQuestions(task.project)) : {},
      ]);
      const covers = { ...covered, ...names };
      return { index, rule, covers };
    }),
  );
  const directions = rules.flatMap((rule) => (rule ? [rule] : []));
  const answers: Record<string, DecisionAnswer | undefined> = { ...facts };
  read.forEach((each, index) => {
    for (const [id, answer] of Object.entries(each))
      answers[`${directionOption(index)}.${id}`] = answer;
  });
  for (const { index, covers } of directions)
    for (const [id, answer] of Object.entries(covers))
      answers[`${directionOption(index)}.${id}`] = answer;
  const none = { pick: undefined, depends: { notNow: false, someone: false }, answers };
  if (Object.values(answers).some((answer) => answer?.outcome === "failed")) return none;
  const covers = new Map(directions.map((each) => [each.index, each.covers]));
  const sure =
    facts.named?.outcome === "answered" &&
    read.every((each, index) => directionSettled(each, covers.get(index)));
  return { answers, ...pickByRules(input, facts, directions), ...(sure ? { sure } : {}) };
}

/** What the read directions and the task's facts give, with nothing left to ask. */
export function pickByRules(
  input: ComputerChoiceInput,
  facts: Record<string, DecisionAnswer | undefined>,
  directions: readonly ReadDirection[],
): ComputerAnswer {
  const { kept } = directionsThatFit(input.directions);
  const { signals, someone } = placeSignals(
    rulePlaces(input.computers),
    ruleTask(input),
    facts,
    directions,
  );
  const source = sourceOf(facts);
  const spoken = (computerId: string | null | undefined) =>
    computerId === undefined ? undefined : signals.get(computerId)?.says?.direction;
  const reread: NonNullable<ComputerAnswer["reread"]> = (computers, reading = {}) => {
    const each = pickFrom(computers, signals, reading, source);
    const at = spoken(each?.computerId);
    return each && { ...each, ...(at === undefined ? {} : { direction: kept[at] as string }) };
  };
  const pick = reread(input.computers);
  const decided =
    spoken(pick?.computerId) ??
    [...signals.values()].find((each) => each.says?.direction !== undefined)?.says?.direction;
  const directed = input.computers.flatMap((computer): NonNullable<ComputerAnswer["directed"]> => {
    const { can, says } = signals.get(computer.computerId) ?? {};
    if (computer.cloud || can === CAN.only || says?.direction === undefined) return [];
    const row = { computerId: computer.computerId, direction: kept[says.direction] as string };
    return says.kind === "use" || says.kind === "avoid"
      ? [{ ...row, says: says.kind }]
      : says.kind === "notnow"
        ? [{ ...row, says: "not-now" }]
        : [];
  });
  return {
    depends: {
      notNow: [...signals.values()].some((each) => each.says?.kind === "notnow"),
      someone,
    },
    ...(decided === undefined ? {} : { direction: kept[decided] as string }),
    directed,
    pick,
    reread,
  };
}

/** Whether every answer a pick rests on was given (`ComputerAnswer.sure`). */
function answersSure(
  computers: readonly ComputerChoiceComputer[],
  version: QuestionVersion,
  answers: Record<string, DecisionAnswer | undefined>,
): boolean {
  const given = (id: string) => answers[id]?.outcome === "answered";
  if (isSignals(version))
    return shortNames(computers).every((name) => given(`can${name}`) && given(`dir${name}`));
  if (!given("computer")) return false;
  const at = computerChoiceOptions(computers).findIndex(
    (each) => each.id === answers.computer?.value,
  );
  const named = computers[at];
  return named === undefined || named.status === "room" || given("ifNotNow");
}

/**
 * One question version whole: its facts, its questions and how its answers
 * read, so the app and the scorer always send a version the same way.
 */
export function computerChoiceAsk(
  input: ComputerChoiceInput,
  version: QuestionVersion,
): {
  version: QuestionVersion;
  state: DecisionState;
  questions: Record<string, DecisionQuestion>;
  read(answers: Record<string, DecisionAnswer | undefined>): ComputerPick | undefined;
} {
  const state = computerChoiceState(input, version);
  if (isSignals(version))
    return {
      version,
      state,
      questions: signalQuestions(input.computers, directionsThatFit(input.directions).kept.length),
      read: (answers) => readSignalPick(input.computers, answers),
    };
  return {
    version,
    state,
    questions: computerChoiceQuestions(input.computers),
    read: (answers) => readComputerPick(input.computers, answers),
  };
}

/**
 * The task's part of what a kept answer was asked about besides reach and
 * presence: its priority and the standing directions that apply, so raising a
 * waiting task's priority or saving a direction asks again on the next pass.
 * The chooser's `askKey` adds the chosen decision model, so switching asks again too.
 */
export function computerAskKey(priority: number, directions: readonly string[]): string {
  const hash = createHash("sha256");
  for (const text of directions) hash.update(`${text}\0`);
  return `${priority}:${hash.digest("hex").slice(0, 16)}`;
}

/**
 * The local quarter hour `at` falls in, as a number that changes once every
 * quarter hour. Every time zone in use is a whole number of quarter hours
 * from UTC (Nepal's +05:45 and Eucla's +08:45 included), so UTC's quarter
 * hours are the person's own whatever their zone.
 */
export function quarterHourOf(at: number): number {
  return Math.floor(at / 900_000);
}

/**
 * The computer question as Automatic placement reaches it: whether its use
 * is on, and the answer for one task among the computers that can run it.
 * It also keeps, per computer, what the newest answer naming a direction
 * said of it (`directed`), for its Settings -> Devices row.
 */
export function computerChooser(
  models: ComputerChoiceModels,
  /** The standing directions that apply to a project's work, each whole. */
  directions: Pick<StandingDirections, "applying">,
  now: () => number = Date.now,
  /** The apps whose code a project holds, read only while a sandbox is one of the places. */
  appsOf: (repo: RepoView) => Promise<readonly ProjectApp[]> = async () => [],
) {
  const said = new Map<
    string | null,
    { says: DirectedSays; direction: string; quarter?: number; repoId: string }
  >();
  const readings: DirectionReadings = new Map();
  return {
    allowed: () => models.allowsUse("computer"),
    /** Whether a task with one computer is asked: only while some direction applies to its project. */
    alone: (repo: RepoView): boolean => directions.applying(repo.id).length > 0,
    askKey: (record: TaskRecord, repo: RepoView): string =>
      `${computerAskKey(
        record.priority,
        directions.applying(repo.id).map((row) => row.text),
      )}:${answererKey(models)}`,
    pick: async (
      record: TaskRecord,
      repo: RepoView,
      shape: WorkShape,
      computers: ComputerChoiceComputer[],
    ): Promise<ComputerAnswer> => {
      const at = now();
      const input: ComputerChoiceInput = {
        task: {
          title: record.title,
          goal: record.intent?.goal ?? record.prompt,
          delivers: shape.deliverable ?? deliverableFor(record.intent ?? undefined, shape.kind),
          ...(shape.kind && shape.kind !== "unclear" ? { kind: shape.kind } : {}),
          project: repo.name,
          priority: record.priority,
          ...(computers.some((computer) => computer.cloud)
            ? { projectApps: await appsOf(repo) }
            : {}),
        },
        directions: directions.applying(repo.id).map((row) => row.text),
        computers,
      };
      const answer = await askComputerChoice(
        models,
        record.id,
        input,
        new AbortController().signal,
        readings,
      );
      for (const row of answer.directed ?? []) {
        const direction = row.direction ?? answer.direction;
        if (direction)
          said.set(row.computerId, {
            says: row.says,
            direction,
            ...(answer.depends.notNow || answer.depends.someone
              ? { quarter: quarterHourOf(at) }
              : {}),
            repoId: repo.id,
          });
      }
      return answer;
    },
    /**
     * Each computer's newest line while it still holds: its direction still
     * applies word for word, and one that keeps work off for now or depends on
     * who uses a computer only in the quarter hour it was answered.
     */
    directed: (): ComputerDirected[] => {
      const quarter = quarterHourOf(now());
      return [...said].flatMap(([computerId, line]) =>
        (line.quarter === undefined || line.quarter === quarter) &&
        directions.applying(line.repoId).some((row) => row.text === line.direction)
          ? [{ computerId, says: line.says, direction: directionQuote(line.direction) }]
          : [],
      );
    },
  };
}
