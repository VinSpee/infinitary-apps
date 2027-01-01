import type { DecisionAnswer, DecisionQuestion, DecisionState } from "@shared/decisions";
import type { Deliverable } from "@shared/routingPolicy";
import type { ProjectApp } from "./projectApps";

/**
 * The computer question for a decision model that weighs each question on its
 * own and explains nothing (`cc21`, INF-24135). Asked to weigh every direction
 * at once, such a model splits its certainty between options that mean nearly
 * the same and falls under its floor. So each standing direction is read alone into one typed rule, the
 * task into a few plain facts, and this file combines them: no question asks
 * the model to weigh one direction against another or against a computer's room.
 */
export const RULES_VERSION = "cc21";

const UNSURE = "unsure";
const YES = "yes";
const NO = "no";
const EVERY = "every";
const ELSEWHERE = "elsewhere";
const ALL = "all";
const NONE = "none";
/** The sandbox as every question names it, whatever its place's id. */
const SANDBOX = "cloud";
/** Every option these questions offer beside the computers, which no computer's id may be. */
export const RESERVED_IDS = [SANDBOX, EVERY, ELSEWHERE, ALL, NONE, YES, NO, UNSURE] as const;

/** One place as these questions name it: its short id, name, and what it is. */
export type RulePlace = {
  /** Letters only, as `shortNames` gives it. */
  id: string;
  computerId: string | null;
  name: string;
  here: boolean;
  cloud: boolean;
  using?: boolean;
};

export type RuleTask = {
  title: string;
  goal: string;
  delivers: Deliverable;
  project: string;
  priority?: number;
  /** The apps the project makes, whose screens need a Mac or a phone to be seen. */
  apps: readonly ProjectApp[];
};

export type PlaceSays = {
  kind: "use" | "avoid" | "notnow" | "last" | "none" | "after";
  /** With `after`, the computer that has to be busy first. */
  computerId?: string | null;
  /** The index of the direction that says so. */
  direction?: number;
};

export type PlaceSignals = { can?: string; says?: PlaceSays };

type Questions = Record<string, DecisionQuestion>;
type Answers = Record<string, DecisionAnswer | undefined>;

// i18n-exempt: served only to the decision model, never shown to a person
const ask = (instructions: string, criteria: Record<string, string>): DecisionQuestion => ({
  type: "choice",
  version: RULES_VERSION,
  instructions,
  criteria: { ...criteria, [UNSURE]: "The facts given do not make the answer clear." },
  abstain: UNSURE,
});
const yesNo = (instructions: string, yes: string, no: string) =>
  ask(instructions, { [YES]: yes, [NO]: no });

const said = (answers: Answers, id: string): string | undefined => {
  const answer = answers[id];
  return answer?.outcome === "answered" ? answer.value : undefined;
};

export function directionState(direction: string): DecisionState {
  return { facts: { standing_instruction: direction } };
}

/** One standing direction, read alone: which place it sets a rule for, and the rule. */
export function directionQuestions(places: readonly RulePlace[]): Questions {
  const computers = places.filter((place) => !place.cloud);
  // i18n-exempt: served only to the decision model, never shown to a person
  return {
    about: yesNo(
      "This is a standing instruction a person gave an app that runs AI tasks on their computers. Is it about WHERE tasks run: which computer or cloud sandbox gets them, or when a computer may get them?",
      "Yes, it sends tasks to a computer or a cloud sandbox, keeps them off one, or says when one may be used.",
      "No, it is about how work is done, written, checked, approved, merged, reported or paid for.",
    ),
    place: ask(
      "Which place does this standing instruction set a rule for? If it lets one place help when another is full, or uses one place last, name the place that helps or comes last. If it sends a kind of task to one place, name that place. If it keeps tasks off a place, name that place.",
      {
        ...Object.fromEntries(
          computers.map((place) => [place.id, `${place.name}, also under a shorter name.`]),
        ),
        [SANDBOX]:
          "A cloud sandbox, or a provider's cloud: also when only the rest, or everything that can leave the person's computers, goes there, and when tasks may never go there.",
        [EVERY]: "Every computer alike, with one rule for all of them.",
        [ELSEWHERE]: "Some other computer, matching none of the names above even when shortened.",
      },
    ),
    rule: ask("What does this standing instruction say about that place?", {
      gets: "It gets tasks: all of them, one kind of task, or tasks that find another computer busy. Also when those tasks are kept off other places.",
      never:
        "It is off limits: no task, or no crew work, may run there at any time, and nothing is sent to it.",
      inuse: "No new task starts there while a person is using it.",
      hours: "It gets tasks only at certain hours or on certain days.",
    }),
    banned: yesNo(
      "Does this standing instruction say that no task at all may run on the place it sets a rule for?",
      "Yes, that place gets no tasks at any time.",
      "No, some tasks or all tasks may run there, at least at some times.",
    ),
    overflow: yesNo(
      "Does this standing instruction use a place only once another computer, or all the others, are busy or full, or only as the last choice?",
      "Yes, the place gets tasks only when another computer is busy or full, or comes last.",
      "No, the place gets its tasks whether or not another computer is busy, or gets none.",
    ),
    busy: ask(
      "This standing instruction lets a place take tasks only once something else is busy or full. What has to be busy or full first?",
      {
        ...Object.fromEntries(
          computers.map((place) => [place.id, `Only ${place.name} has to be busy or full.`]),
        ),
        [ALL]: "All the other computers, or more than one of them, have to be busy or full.",
      },
    ),
    ahead: ask(
      "Which computer does this standing instruction ask tasks to go to first, before any other may help?",
      {
        ...Object.fromEntries(computers.map((place) => [place.id, `${place.name} comes first.`])),
        [NONE]: "It names no computer that comes first.",
      },
    ),
    first: yesNo(
      "Does this standing instruction ask for one computer as the first choice for certain tasks, and let another one help when it is full?",
      "Yes, it names a first choice for those tasks and a second one that may help.",
      "No, it only says when a place may be used, or sends tasks to one place.",
    ),
    helper: ask(
      "Which place does this standing instruction let take tasks only when another computer is busy or full? Name the place that may help, not the computer that has to be busy.",
      {
        ...Object.fromEntries(
          computers.map((place) => [
            place.id,
            `${place.name}, also under a shorter name, may help.`,
          ]),
        ),
        [SANDBOX]: "A cloud sandbox may help.",
        [NONE]: "It speaks of no place that may help when another is busy.",
      },
    ),
    keptfor: ask(
      "Which place does this standing instruction keep for certain tasks only, so that all other tasks have to run somewhere else?",
      {
        ...Object.fromEntries(
          computers.map((place) => [
            place.id,
            `${place.name}, also under a shorter name, is kept for certain tasks.`,
          ]),
        ),
        [SANDBOX]: "A cloud sandbox is kept for certain tasks.",
        [NONE]: "It keeps no place for certain tasks only.",
      },
    ),
    closed: yesNo(
      "Does this standing instruction keep all other tasks off the place it names, so that only the tasks it describes may run there?",
      "Yes, only the tasks it describes may run there.",
      "No, it says where some tasks go, and other tasks may still run there too.",
    ),
    onlyanswers: yesNo(
      "Does this standing instruction send only one kind of task to that place: tasks that end in an answer, an investigation, research or a plan, and not tasks that change a project?",
      "Yes, it is about questions, investigations, research or planning.",
      "No, it is about every task or about another kind of task.",
    ),
    oneproject: yesNo(
      "Is this standing instruction only about the tasks of one project, which it names?",
      "Yes, it names one project and is about that project's tasks.",
      "No, it names no project.",
    ),
    limits: yesNo(
      "Is this standing instruction only about some tasks: one kind of work, one project or one priority? Crew work, tasks that need no Mac, tasks that can run on Linux, and tasks that need none of the person's computers all count as every task.",
      "Yes, it names a kind of work, a project or a priority.",
      "No, it is about every task, all crew work, or every task that needs no Mac or can run on Linux.",
    ),
    kind: ask("Which tasks is this standing instruction about?", {
      [ALL]:
        "Every task, all crew work, or every task that can run on Linux or needs none of the person's own computers.",
      docs: "Writing or changing documentation.",
      answers: "Tasks that end in an answer, an investigation, research or a plan.",
      code: "Changes to code.",
      windows: "Tasks about Windows.",
      project: "The tasks of one named project.",
      priority: "Tasks of a certain priority, such as urgent or P0.",
      other: "Another kind of task.",
    }),
    priority: ask(
      "Which priorities does this standing instruction let run on the place it names?",
      {
        pzero: "Only urgent (P0).",
        pone: "Urgent and high (P0 and P1).",
        ptwo: "Urgent, high and normal (P0, P1 and P2).",
        [NONE]: "It says nothing about priority.",
      },
    ),
  };
}

export type DirectionRule = {
  place: string;
  rule: "gets" | "never" | "inuse" | "hours";
  /** It gets tasks only once `busy`, or every other computer, has no room. */
  overflow: boolean;
  busy?: string;
  first: boolean;
  closed: boolean;
  /** Whether it is about one named project: certain when a question says so outright, sure, or only possible. */
  project?: "certain" | "sure" | "maybe";
  kind: string;
  priority?: number;
};

/**
 * Whether the model was sure what a direction says of where tasks run, so work already running
 * may be moved on it: `about` alone settles one that says nothing of that.
 */
export function directionSettled(answers: Answers, asked: Answers = {}): boolean {
  if (said(answers, "about") === NO) return true;
  return (
    said(answers, "place") !== undefined &&
    said(answers, "rule") !== undefined &&
    Object.values(asked).every((answer) => answer?.outcome === "answered")
  );
}

const LOWEST: Record<string, number> = { pzero: 0, pone: 1, ptwo: 2 };

/** The rule one direction sets, or undefined when it sets none or the model is unsure which. */
export function readDirectionRule(answers: Answers): DirectionRule | undefined {
  const first = said(answers, "first") === YES;
  const ahead = placeOf(said(answers, "ahead"));
  const listedPlace = said(answers, "place");
  const priority = LOWEST[said(answers, "priority") ?? ""];
  // Naming one other computer that has to be busy first says as much as a sure yes would.
  const waitsFor = said(answers, "busy") ?? (first ? ahead : undefined);
  // A direction that names a helper and the computer it helps, or one place and what it is kept
  // for, splits the answer on the place, or gives the wrong one of the two; asked alone, each is clear.
  const helper = placeOf(said(answers, "helper"));
  const keptFor = placeOf(said(answers, "keptfor"));
  const named =
    helper !== undefined && helper !== waitsFor && listedPlace === waitsFor && !first
      ? helper
      : (listedPlace ??
        (helper !== undefined && waitsFor !== undefined && helper !== waitsFor && !first
          ? helper
          : keptFor));
  const overflow =
    said(answers, "overflow") ??
    (waitsFor !== undefined && waitsFor !== named && waitsFor !== ALL ? YES : undefined);
  // One sentence that sends tasks to a place and keeps others off it splits this answer; a place
  // its tasks go to first, or that takes only some tasks or the overflow, is one that gets them.
  const rule =
    (said(answers, "rule") as DirectionRule["rule"] | undefined) ??
    (named !== undefined &&
    (ahead === named ||
      priority !== undefined ||
      overflow === YES ||
      said(answers, "closed") === YES ||
      said(answers, "banned") === NO)
      ? "gets"
      : undefined);
  // A first choice with helpers, or a computer someone is using, names two places, which splits
  // the answer on the place; the one that comes first, or the one in use, is enough.
  const spare = rule === "inuse" ? said(answers, "busy") : first ? ahead : undefined;
  const place = named ?? (spare === ALL ? undefined : spare);
  if (said(answers, "about") === NO || !place || !rule || place === ELSEWHERE) return undefined;
  const listed = said(answers, "kind");
  const limits = said(answers, "limits");
  const oneproject = said(answers, "oneproject");
  const project =
    listed === "project" || (oneproject === YES && limits !== NO)
      ? "certain"
      : oneproject !== NO && limits === YES
        ? "sure"
        : oneproject === NO
          ? undefined
          : "maybe";
  // The questions that ask about one kind alone settle what the list of kinds splits over.
  const kind: string =
    priority !== undefined
      ? "priority"
      : said(answers, "onlyanswers") === YES
        ? "answers"
        : listed !== undefined && listed !== "other" && listed !== "project"
          ? listed
          : limits === YES && project === undefined
            ? "other"
            : ALL;
  return {
    place,
    rule,
    overflow: overflow === YES,
    ...(waitsFor ? { busy: waitsFor } : {}),
    first,
    closed: said(answers, "closed") === YES,
    ...(project ? { project } : {}),
    kind,
    ...(priority !== undefined ? { priority } : {}),
  };
}

// i18n-exempt: served only to the decision model, never shown to a person
const DELIVERS: Record<Deliverable, string> = {
  answer: "an answer, investigation or plan; no change to a project",
  change: "a change to the project",
  operation:
    "an operation: something done outside the project, such as a release, a post or a cleanup",
};

// i18n-exempt: served only to the decision model, never shown to a person
const PRIORITIES = ["urgent (P0)", "high (P1)", "normal (P2)", "low (P3)"] as const;

// i18n-exempt: served only to the decision model, never shown to a person
const APP_WORDS: Record<ProjectApp, string> = {
  desktop: "a Mac, Windows and Linux desktop app",
  mac: "a Mac app",
  ios: "an iPhone and iPad app",
  android: "an Android app",
};

function appWords(apps: readonly ProjectApp[]): string {
  const words = Object.entries(APP_WORDS).flatMap(([app, said]) =>
    apps.some((each) => each === app) ? [said] : [],
  );
  const last = words.pop();
  // i18n-exempt: served only to the decision model, never shown to a person
  if (!last) return "No app with screens is known.";
  // i18n-exempt: served only to the decision model, never shown to a person
  return `The project makes ${words.length ? `${words.join(", ")} and ${last}` : last}.`;
}

export function taskState(task: RuleTask, places: readonly RulePlace[]): DecisionState {
  return {
    facts: {
      task_title: task.title,
      task_goal: task.goal,
      task_delivers: DELIVERS[task.delivers],
      project: task.project,
      // Only whether a sandbox can do the work turns on what the project's screens need.
      ...(places.some((place) => place.cloud)
        ? {
            project_apps: appWords(task.apps),
          }
        : {}),
    },
  };
}

const placeOf = (answer: string | undefined) => (answer === NONE ? undefined : answer);

/** The computer the task's words settle: what they say outright, or where the thing it works on is. */
const namedPlace = (answers: Answers): string | undefined =>
  said(answers, "named") ?? said(answers, "on");

/** What each fact against the sandbox is worth; a sum of `TOO_MUCH` keeps the task on a computer. */
const NEEDS = ["files", "records", "kept", "fits", "screen", "photo"] as const;
const TOO_MUCH = 3;

/** The task's own facts: a computer its words name, and, where a sandbox is listed, what the work needs. */
export function taskQuestions(places: readonly RulePlace[]): Questions {
  const computers = places.filter((place) => !place.cloud);
  // i18n-exempt: served only to the decision model, never shown to a person
  const named = ask(
    "Do the task's own words say which of the person's computers it must run on? A computer mentioned only as the place where a problem was seen does not count.",
    {
      ...Object.fromEntries(
        computers.map((place) => [
          place.id,
          `They say to run it on ${place.name}, or the work is on ${place.name} itself.${place.here ? ' "This computer" and "this Mac" mean this one.' : ""}`,
        ]),
      ),
      [ELSEWHERE]: "They name another computer or device to run it on.",
      [NONE]: "They do not say which computer to run it on.",
    },
  );
  // i18n-exempt: served only to the decision model, never shown to a person
  const docs = yesNo(
    "Does this task change only documentation or other written text for readers, and no code or tests?",
    "Yes, only documentation changes.",
    "No, it changes code or tests, or it changes nothing.",
  );
  // i18n-exempt: served only to the decision model, never shown to a person
  const windows = yesNo(
    "Is this task about Windows: a problem, a change or a check of how something works on a Windows PC?",
    "Yes, it is about how something works on Windows.",
    "No, it is not about Windows, or names it only in passing.",
  );
  // i18n-exempt: served only to the decision model, never shown to a person
  const on = ask(
    "Is what this task works on, such as a program, a file, a setting, a noise or a window, on one certain computer of the person's?",
    {
      ...Object.fromEntries(
        computers.map((place) => [
          place.id,
          `Yes, on ${place.name}, also under a shorter name.${place.here ? ' "This computer" and "this Mac" mean this one.' : ""}`,
        ]),
      ),
      [ELSEWHERE]: "Yes, on another computer or device.",
      [NONE]: "No, it works on a project's code, documents, GitHub or the web.",
    },
  );
  if (!places.some((place) => place.cloud)) return { named, on, docs, windows };
  // i18n-exempt: served only to the decision model, never shown to a person
  return {
    named,
    on,
    docs,
    windows,
    doing: ask("What does the worker mostly do in this task?", {
      read: "Reads code, git, GitHub, the web or task records and writes an answer, a check result or a plan.",
      github: "Posts, starts or deletes something on GitHub or another website.",
      behind: "Changes code behind the screen, tests, scripts, build files, docs or written rules.",
      screens: "Changes what an app's screens show or how they look or behave.",
      platform:
        "Changes or tests how an app works with macOS, Windows, iPhone or Android, such as sign-in, keychain, windows, installing or updating.",
      computer:
        "Looks at, runs or changes something on one of the person's own computers or phones.",
    }),
    files: yesNo(
      "Does doing this task need something that exists only on the person's own computers: the app's logs, crash or freeze records, saved sessions or usage records there, recordings, personal files, installed programs, settings or signed-in accounts? The project's code, git history, GitHub, the web and the app's shared task list are available anywhere and do not count. Judge only what the worker has to do, not what the task quotes or tells as background.",
      "The work must read, run or change something that is only on one of the person's computers.",
      "Everything the work needs is in the code, on GitHub, on the web, in the task list or in the task's own words.",
    ),
    records: yesNo(
      "Must the worker look at what happened on one of the person's own computers or phones: a log, trace, crash, freeze or slowdown, a recorded call or session, usage numbers kept there, a folder on that computer, or a personal document? Judge only what the worker has to do, not what the task quotes or tells as background.",
      "Yes, the task investigates or measures something that happened or is kept on the person's own computer or phone.",
      "No, the task works from the project's code, git, GitHub, the web, the task list or what the task itself says.",
    ),
    kept: yesNo(
      "Does the worker need to open or change something kept only on the person's own computer or phone? Examples: the app's logs, traces, crash or slowdown records, recorded calls or chats, usage history, a folder path on that computer, personal documents, installed programs. Judge only what the worker has to do, not what the task quotes or tells as background.",
      "Yes: the work plainly needs such a thing.",
      "No: the code, git, GitHub, the web and the shared task list are enough.",
    ),
    fits: yesNo(
      "The worker gets a Linux machine with the project's code, its automated tests, git, GitHub and the internet. It has no Mac, no Windows, no phone, and nothing from the person's own computers. Is that enough to finish this task? Judge only what the worker has to do, not what the task quotes or tells as background.",
      "Yes, that is enough.",
      "No, the task needs a Mac, Windows, a phone or something from the person's computers.",
    ),
    live: yesNo(
      "Does this task have to look at, measure or run a live service or a signed-in AI account to be done: a running server, its dashboard or data, a build machine, or an AI subscription's own replies, such as measuring how well an AI worker or model does?",
      "Yes, it needs access to something running or signed in, beyond GitHub and the web.",
      "No, reading or changing the code, GitHub, the web or the task list is enough.",
    ),
    screen: yesNo(
      "When this task is finished, will a person see something different in the app: a screen, window, card, panel, settings row, button, picture, animation or the words shown there?",
      "The finished work changes what people see in the app.",
      "The finished work changes nothing people see in the app: it is an answer, a plan, a check, or work on code behind the screen, tests, docs, scripts or rules.",
    ),
    photo: yesNo(
      "Would a careful worker have to open the app and take pictures of its screens to show this task was done right?",
      "Yes, the change shows on the app's screens.",
      "No, tests or a written answer show it.",
    ),
  };
}

/**
 * Whether a cloud sandbox can do the whole task. A plain no to that, or work
 * that needs one computer or something live, is enough alone; of the rest, a
 * sure answer against it counts two and an unsure one counts one. A task that only reads or answers
 * changes no screen, so of the questions about screens only a sure need for pictures counts there.
 */
export function sandboxFits(task: Pick<RuleTask, "delivers">, answers: Answers): string {
  const doing = said(answers, "doing");
  const named = namedPlace(answers);
  if (placeOf(named) || placeOf(said(answers, "on"))) return NO;
  if (doing === "computer" || said(answers, "live") === YES || said(answers, "fits") === NO)
    return NO;
  const reads = task.delivers === "answer" || doing === "read" || doing === "github";
  const against = NEEDS.reduce(
    (sum, need) => {
      const value = said(answers, need);
      if (reads && (need === "screen" || (need === "photo" && value !== YES))) return sum;
      const bad = need === "fits" ? NO : YES;
      return sum + (value === undefined ? 1 : value === bad ? 2 : 0);
    },
    named === undefined ? 1 : 0,
  );
  return against < TOO_MUCH ? YES : NO;
}

export function coversState(direction: string, task: RuleTask): DecisionState {
  return {
    facts: {
      standing_instruction: direction,
      task_title: task.title,
      task_goal: task.goal.slice(0, 1_500),
      task_delivers: DELIVERS[task.delivers],
      ...(task.priority === undefined
        ? {}
        : { task_priority: PRIORITIES[Math.min(3, Math.max(0, Math.round(task.priority)))] }),
      project: task.project,
    },
  };
}

/** Which project a direction names, asked with its words alone and beside each project's own name. */
export function projectQuestions(project: string): Questions {
  // i18n-exempt: served only to the decision model, never shown to a person
  return {
    names: ask("Which project's name does this standing instruction contain?", {
      this: `The name "${project}".`,
      another: `The name of a different project, not "${project}".`,
      [NONE]:
        "No project's name. The names of computers, companies, tools and kinds of work do not count.",
    }),
  };
}

/** Whether a direction about an unlisted kind of work is about this task. */
// i18n-exempt: served only to the decision model, never shown to a person
export const COVERS_QUESTIONS: Questions = {
  covers: yesNo(
    "Is this task one of the tasks the standing instruction is about? Judge only whether the task is of that kind; where it runs and whether a computer is busy do not matter.",
    "Yes, the task is of the kind the instruction names.",
    "No, the instruction is about a different kind of task.",
  ),
};

/** The further questions a rule needs: the other kinds are read from facts already held. */
export function needsMore(rule: DirectionRule): { covers: boolean; names: boolean } {
  if (rule.rule === "hours" || rule.rule === "inuse") return { covers: false, names: false };
  return {
    covers: rule.kind === "other" && !rule.project,
    names: rule.project !== undefined,
  };
}

function covers(rule: DirectionRule, task: RuleTask, facts: Answers, asked: Answers): boolean {
  if (rule.project) {
    const names = said(asked, "names");
    if (names === "another") return false;
    // A project's name can look like any other word, so a direction surely about one project
    // is about this task only where its project is the one named.
    if (rule.project === "certain" && names !== "this") return false;
    if (names === undefined && rule.project === "sure") return false;
  }
  switch (rule.kind) {
    case ALL:
      return true;
    case "answers":
      return task.delivers === "answer";
    case "code":
      return task.delivers === "change" && said(facts, "docs") !== YES;
    case "docs":
      return said(facts, "docs") === YES;
    case "windows":
      // A sandbox has no Windows, so a direction that sends it work means work without a Mac.
      return rule.place === SANDBOX || said(facts, "windows") === YES;
    case "priority":
      return (task.priority ?? 2) <= (rule.priority ?? 1);
    default:
      return said(asked, "covers") === YES;
  }
}

/** Strongest first: what a direction says of a place itself outweighs what sending work elsewhere implies, and last, which needs every other computer busy, one that has to be. */
const STRENGTH = ["avoid", "notnow", "use", "last", "after"] as const;

export type ReadDirection = { index: number; rule: DirectionRule; covers: Answers };

/** Every place's signals, and whether any rule turns on someone using a computer. */
export function placeSignals(
  places: readonly RulePlace[],
  task: RuleTask,
  facts: Answers,
  directions: readonly ReadDirection[],
): { signals: Map<string | null, PlaceSignals>; someone: boolean } {
  const says = new Map<RulePlace, PlaceSays>();
  const implied = new Map<RulePlace, PlaceSays>();
  let someone = false;
  const put = (place: RulePlace, next: PlaceSays) => {
    const held = says.get(place);
    // Two computers that each have to be busy first: it comes after both, as one used last does.
    if (held?.kind === "after" && next.kind === "after" && held.computerId !== next.computerId) {
      says.set(place, { ...held, kind: "last", computerId: undefined });
      return;
    }
    const rank = (each: PlaceSays) => STRENGTH.indexOf(each.kind as (typeof STRENGTH)[number]);
    if (!held || rank(next) < rank(held)) says.set(place, next);
  };
  for (const { index, rule, covers: asked } of directions) {
    const targets = places.filter((place) =>
      rule.place === EVERY ? !place.cloud : rule.place === (place.cloud ? SANDBOX : place.id),
    );
    if (!targets.length) continue;
    const covered = covers(rule, task, facts, asked);
    const direction = index;
    for (const target of targets) {
      if (rule.rule === "inuse") {
        someone = true;
        if (target.using) put(target, { kind: "notnow", direction });
      } else if (rule.rule === "never") {
        // Unsure whether a ban reaches this task, keep it off: the ban is the person's own word.
        if (covered || (needsMore(rule).covers && said(asked, "covers") !== NO))
          put(target, { kind: "avoid", direction });
      } else if (rule.rule === "gets" && rule.overflow) {
        if (!covered) continue;
        if (rule.first && target.id === rule.busy) {
          put(target, { kind: "use", direction });
          // With one other computer, that one is the helper the direction speaks of.
          const others = places.filter((place) => !place.cloud && place !== target);
          if (others.length === 1)
            put(others[0] as RulePlace, {
              kind: "after",
              computerId: target.computerId,
              direction,
            });
          continue;
        }
        const busy = places.find(
          (place) => !place.cloud && place !== target && place.id === rule.busy,
        );
        put(
          target,
          busy
            ? { kind: "after", computerId: busy.computerId, direction }
            : { kind: "last", direction },
        );
        if (busy && rule.first) put(busy, { kind: "use", direction });
      } else if (rule.rule === "gets") {
        // A place kept for some priorities takes them; it does not call them away from the others.
        if (rule.kind === "priority" && !target.cloud) {
          if (!covered) put(target, { kind: "avoid", direction });
        } else if (covered) {
          put(target, { kind: "use", direction });
          if (!target.cloud && rule.place !== EVERY)
            for (const other of places)
              if (other !== target && !other.cloud)
                implied.set(other, { kind: "avoid", direction });
        } else if (rule.closed) put(target, { kind: "avoid", direction });
      }
    }
  }
  const named = namedPlace(facts);
  const signals = new Map<string | null, PlaceSignals>();
  for (const place of places) {
    const can = place.cloud ? sandboxFits(task, facts) : named === place.id ? "only" : YES;
    const what = says.get(place) ?? implied.get(place) ?? { kind: "none" as const };
    signals.set(place.computerId, { can, says: what });
  }
  return { signals, someone };
}
