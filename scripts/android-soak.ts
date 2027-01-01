/**
 * The verdict on the Android build that is on its way to everyone, and what the crew is woken for
 * (docs/android/soak-check.md). Everything here is a function of what was read; scripts/android-soak-check.ts reads it,
 * keeps the watch and halts a public build.
 */
import { SOAK_HOURS } from "./android-release-steps.ts";

export const HOUR = 3_600_000;

/** The bars of the approved plan (docs/android/release-steps.md, "Pass and stop"). */
export const BARS = {
  phones: 25,
  /** Android's version for each API level that needs a phone of its own. */
  androids: { 36: "Android 16", 37: "Android 17" },
  publicPeople: 2,
  crashRate: 0.0109,
  freezeRate: 0.0047,
  /** Hourly looks last a day after release; the fourth morning after that day is the first one past `watchedHours`. */
  hourlyHours: 24,
  watchedHours: 4 * 24,
} as const;

/**
 * How old a reading may be and still count, in hours. Google refreshes crashes once a night and can miss one night;
 * its daily rates close a day or two behind. Diagnostics answers as it is asked.
 */
export const MAX_AGE = { play: 48, rates: 96, phones: 2 } as const;

/** How long a reading may stay missing before the crew is woken for it. */
export const MISSING_HOURS = 3;

/** Something read, with the time it speaks for; null when it could not be read. */
export type Reading<T> = { at: number; value: T } | null;

/** One crash or freeze Google groups under an id. One the public build this goes out over had `before` is not new, though Google's rate counts it. */
export type Fault = { id: string; kind: "crash" | "freeze"; people: number; before?: boolean };

export type Readings = {
  play: Reading<Fault[]>;
  /** The share of people with a crash or a freeze, null for one Google does not show yet. */
  rates: Reading<{ crash: number | null; freeze: number | null }>;
  /** The most people Google counted on one day with a crash, and with a freeze, whichever one each of them had. */
  people: Reading<{ crash: number; freeze: number }>;
  /**
   * Phones on this version: how many used it and how many started after a crash or a freeze of it. Only some phones can
   * tell: `byApi` counts among the `toldApi` used phones that named their Android version, and a crash or a freeze is
   * ruled out only for the `toldLastRun` used phones that said how their last run ended.
   */
  phones: Reading<{ used: number; toldApi: number; byApi: Record<string, number>; toldLastRun: number; crashed: number; frozen: number }>;
  /** What the crew read in testers' reports. */
  reports: Reading<"none" | "blocking">;
};

export type Verdict = "pass" | "wait" | "stop";
export type Judgment = {
  verdict: Verdict;
  /** What is short or missing, in words the card can repeat. */
  missing: string[];
  /** What stops the build, each by a name that stays the same between looks; a rate's name holds the rate. */
  causes: string[];
  /** What the crew is told of a public build that it does not stop for, named in the same way. */
  look: string[];
};

const fresh = <T>(reading: Reading<T>, maxAge: number, now: number): reading is { at: number; value: T } =>
  reading !== null && reading.at <= now && now - reading.at <= maxAge * HOUR;

/** The fewest people the readings show with a crash or a freeze. One person can have two, so different ones are never added up. */
export const affected = (kind: Fault["kind"], { play, people, phones }: Pick<Readings, "play" | "people" | "phones">): number =>
  Math.max(
    people?.value[kind] ?? 0,
    phones?.value[kind === "crash" ? "crashed" : "frozen"] ?? 0,
    ...(play?.value ?? []).filter((fault) => fault.kind === kind).map((fault) => fault.people),
  );

/** A rate as a cause, to a tenth of a percent rounded up: records are public, and an exact share says more about how many people there are. */
const rateName = (kind: Fault["kind"], rate: number) => `rate:${kind}:${(Math.ceil(Number((rate * 1000).toFixed(6))) / 10).toFixed(1)}%`;
const RATE_NAME = /^(rate:\w+):([\d.]+)%$/;

/** Whether the captain accepted a cause: a fault for good, a rate only up to the highest one accepted. */
const isKnown = (cause: string, known: readonly string[]) => {
  const [, name, rate] = RATE_NAME.exec(cause) ?? [];
  return known.some((accepted) => {
    const [, same, upTo] = RATE_NAME.exec(accepted) ?? [];
    return accepted === cause || (name !== undefined && name === same && Number(rate) <= Number(upTo));
  });
};

export type Question = {
  audience: "testers" | "everyone";
  /** When that audience got the build; null while no soaking request has confirmed testers have it. */
  since: number | null;
  /** The hours testers need, `SOAK_HOURS`. */
  hours: number;
  readings: Readings;
  /** Causes the captain already accepted, by publishing or resuming over them. */
  known: readonly string[];
  now: number;
};

/** Pass, wait or stop. A fault counts however old its reading is; only fresh readings can pass. */
export function judge({ audience, since, hours, readings, known, now }: Question): Judgment {
  const { play, rates, phones, reports } = readings;
  const causes: string[] = [];
  const look: string[] = [];
  const missing: string[] = [];
  const people = audience === "testers" ? 1 : BARS.publicPeople;
  const shown = audience === "everyone" && fresh(rates, MAX_AGE.rates, now) ? rates.value : { crash: null, freeze: null };
  for (const kind of ["crash", "freeze"] as const) {
    const rate = shown[kind];
    if (rate !== null && rate >= (kind === "crash" ? BARS.crashRate : BARS.freezeRate)) {
      if (affected(kind, readings) >= BARS.publicPeople) causes.push(rateName(kind, rate));
      // Named without its rate: one person's share would tell the public how many people there are.
      else if (!isKnown(rateName(kind, rate), known)) look.push(`rate:${kind}`);
    }
    const counted = (play?.value ?? []).filter((fault) => fault.kind === kind && !fault.before && fault.people >= people).map(({ id }) => `play:${id}`);
    if (phones && phones.value[kind === "crash" ? "crashed" : "frozen"] >= people) counted.push(`diagnostics:${kind}`);
    // Once Google shows a rate, the rate alone stops a public build.
    (rate !== null || (audience === "everyone" && kind === "freeze") ? look : causes).push(...counted);
  }
  if (audience === "testers" && reports?.value === "blocking") causes.push("report");

  const ends = since === null ? null : since + (audience === "testers" ? hours : BARS.watchedHours) * HOUR;
  if (ends === null) missing.push("no request has confirmed that testers have the build");
  else if (now < ends) missing.push(audience === "testers" ? `testers have not had it for ${hours} hours` : "its days in public are not over");
  if (!fresh(play, MAX_AGE.play, now)) missing.push("no recent crash list from Google Play");
  if (!fresh(phones, MAX_AGE.phones, now)) missing.push("no recent phone counts from Diagnostics");
  else if (audience === "testers") {
    if (phones.value.used < BARS.phones) missing.push(`fewer than ${BARS.phones} phones used it`);
    // The bar's phones are the ones with no crash, which a phone that never told may not be.
    if (phones.value.toldLastRun < BARS.phones) missing.push(`fewer than ${BARS.phones} phones that used it told how their last run ended`);
    for (const [api, name] of Object.entries(BARS.androids)) if (!((phones.value.byApi[api] ?? 0) >= 1)) missing.push(`no phone that told its Android version was on ${name}`);
  } else if (phones.value.toldLastRun < 1) missing.push("no phone that used it told how its last run ended");
  if (audience === "testers" && !(reports && ends !== null && reports.at >= ends && reports.at <= now)) missing.push("testers' reports are not read since their time ended");

  const unknown = causes.filter((cause) => !isKnown(cause, known));
  return {
    verdict: unknown.length > 0 ? "stop" : missing.length > 0 ? "wait" : "pass",
    missing,
    causes: unknown,
    look: look.filter((cause) => !isKnown(cause, known)),
  };
}

/** Where the build is: with Google, with testers, with everyone, stopped, or past its watch. */
export type Phase = "google" | "testers" | "everyone" | "stopped" | "over";

/** What the check remembers between looks. It is public, so it names what is missing and never a count of phones. */
export type Watch = {
  build: string;
  version: string;
  phase: Phase;
  /** The stopped build this one replaces. */
  replaces: string | null;
  /** The public build it goes out over; a crash that one did not have is new. */
  over: string | null;
  testersSince: number | null;
  publicSince: number | null;
  hours: number;
  verdict: Verdict;
  missing: string[];
  causes: string[];
  known: string[];
  reports: Readings["reports"];
  unreadSince: number | null;
  /** What the crew was already woken for. */
  told: string[];
};

/** What the crew is woken for, each with the words its record carries. */
export const WAKES = {
  "publish-testers": "Google approved it for testers: press Publish for testers",
  "confirm-testers": "testers have it: request soaking and production",
  rejected: "Google did not approve it",
  stop: "stop: halt it and fix it",
  "day-ended": "the testers' time ended: read their reports and bring the Publish card",
  "public-approved": "Google approved it for everyone",
  halted: "stop: it was halted for everyone, tell the captain and fix it",
  "press-halt": "stop: Play still gives it to new phones, press Halt in Play Console",
  "look-rate": "Google's rate is over its limit and no second person is known, so it was not halted: tell the captain",
  look: "two people had a new crash or freeze: look at it",
  readings: "a reading has been missing for hours: find out why",
  "watch-ended": "its days in public ended",
} as const;
export type Wake = keyof typeof WAKES;

export type PlayStage = "none" | "pending" | "approved" | "rejected" | "live" | "halted";
export type Look = {
  now: number;
  build: string;
  version: string;
  /** The check has watched no build before: one already public then had its testers' time before the check existed. */
  first: boolean;
  testers: PlayStage;
  everyone: PlayStage;
  /** A halt was asked, on Play or by a request, and no later resumed request passed. */
  stopped: boolean;
  confirmedAt: number | null;
  replaces: string | null;
  over: string | null;
  fixAlone: boolean;
  /** Null when this look read only Play's tracks. */
  readings: Omit<Readings, "reports"> | null;
  /** What the crew says now about testers' reports; null when it says nothing. */
  reports: "none" | "blocking" | null;
};

const union = (...lists: (readonly string[])[]) => [...new Set(lists.flat())];

/** One look at a build, `mine` being its watch so far: the watch after it, what the crew is newly woken for, and whether to halt the build now. */
export function advance(mine: Watch | null, look: Look): { watch: Watch; wakes: Wake[]; halt: boolean } {
  const { now, build } = look;
  const live = look.everyone === "live" || look.everyone === "halted";
  const publicSince = mine?.publicSince ?? (live ? now : null);
  const watched = (live && look.first) || mine?.phase === "over";
  const accepted = mine !== null && ((mine.phase === "stopped" && !look.stopped) || (mine.phase === "testers" && live));
  const known = accepted ? union(mine.known, mine.causes) : (mine?.known ?? []);
  const held = accepted ? [] : (mine?.causes ?? []);
  const audience = live ? "everyone" : "testers";
  const testersSince = look.confirmedAt ?? mine?.testersSince ?? null;
  const hours = look.fixAlone ? SOAK_HOURS.fixAlone : SOAK_HOURS.build;
  const reports = look.reports ? { at: now, value: look.reports } : (mine?.reports ?? null);
  const reached = live || look.testers === "live" || look.testers === "halted";
  const seen =
    look.readings && reached
      ? judge({ audience, since: live ? publicSince : testersSince, hours, readings: { ...look.readings, reports }, known, now })
      : null;
  const causes = union(held, seen?.causes ?? []);
  // The last morning's own reading ends the watch, and one that finds a fault does not.
  const ended = watched || (seen !== null && causes.length === 0 && publicSince !== null && now >= publicSince + BARS.watchedHours * HOUR);
  const phase: Phase = look.stopped ? "stopped" : live ? (ended ? "over" : "everyone") : look.testers === "live" ? "testers" : "google";
  const unread = look.readings && !(fresh(look.readings.play, MAX_AGE.play, now) && fresh(look.readings.phones, MAX_AGE.phones, now));

  const watch: Watch = {
    build,
    version: look.version,
    phase,
    replaces: look.replaces,
    over: look.over,
    testersSince,
    publicSince,
    hours,
    // Causes outlast the look that found them, and without a judgment nothing says the build still passes.
    verdict: phase === "stopped" || (causes.length > 0 && phase !== "over") ? "stop" : (seen?.verdict ?? (phase === "over" ? (mine?.verdict ?? "wait") : "wait")),
    missing: phase === "google" ? [] : (seen?.missing ?? mine?.missing ?? []),
    causes,
    known,
    reports,
    unreadSince: seen === null ? (mine?.unreadSince ?? null) : unread ? (mine?.unreadSince ?? now) : null,
    // A resumed build that must stop again needs its next halt watched too.
    told: (mine?.told ?? []).filter((name) => !(accepted && name === "press-halt")),
  };
  const wakes: Wake[] = [];
  const tell = (wake: Wake, name: string = wake) => {
    if (watch.told.includes(name)) return;
    watch.told = [...watch.told, name];
    if (!wakes.includes(wake)) wakes.push(wake);
  };

  if (phase === "google") {
    if (look.testers === "approved") tell("publish-testers");
    if (look.testers === "rejected") tell("rejected");
  }
  if (phase === "testers") {
    if (testersSince === null) tell("confirm-testers");
    for (const cause of watch.causes) tell("stop", `stop:${cause}`);
    if (look.everyone === "rejected") tell("rejected", "rejected:everyone");
    if (testersSince !== null && now >= testersSince + hours * HOUR) {
      const first = !watch.told.includes("day-ended");
      tell("day-ended");
      if (look.everyone === "approved") {
        if (first) watch.told = union(watch.told, ["public-approved"]);
        else tell("public-approved");
      }
    }
  }
  const halt = phase === "everyone" && watch.causes.length > 0;
  if (halt) for (const cause of watch.causes) tell("halted", `halted:${cause}`);
  if (phase === "everyone") for (const cause of seen?.look ?? []) tell(cause.startsWith("rate:") ? "look-rate" : "look", `look:${cause}`);
  // A halt whose own look could not be recorded still reaches the captain.
  if (phase === "stopped" && live && mine?.phase === "everyone" && !watch.told.some((name) => name.startsWith("halted:"))) tell("halted", "halted:asked");
  if (phase === "stopped" && (look.everyone === "live" || look.testers === "live")) tell("press-halt");
  if ((phase === "testers" || phase === "everyone") && watch.unreadSince !== null && now - watch.unreadSince >= MISSING_HOURS * HOUR) {
    tell("readings", `readings:${watch.unreadSince}`);
  }
  if (phase === "over" && mine && mine.phase !== "over") tell("watch-ended");
  return { watch, wakes, halt };
}

/** The hour of a time where Google counts its days. */
const pacificHour = (time: number) =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(time));

/** Whether this look reads crashes and phones: every hour with testers and for a day after release, then each morning. */
export function readsNow(phase: Phase, publicSince: number | null, now: number): boolean {
  if (phase === "google" || phase === "over") return false;
  if (publicSince === null || now - publicSince < BARS.hourlyHours * HOUR) return true;
  // Google's night ends at midnight there. GitHub starts a scheduled run late or skips one, so two hours each count.
  return [8, 9].includes(pacificHour(now));
}
