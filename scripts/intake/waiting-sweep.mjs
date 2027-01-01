/**
 * What the day's first round asks for once GitHub has sent its thank-yous (docs/outside-intake.md,
 * "Thanked on GitHub"): to drop each waiting task whose item is thanked, and one round for the
 * finished ones GitHub could not answer, each again only once something moved since a round looked
 * at it. It reads the task list, goals, issue numbers and times the list step saved, and prints only
 * task keys and the reads still to save, never a goal: one can quote a stranger.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { RELEASED } from "../intake-labels.mjs";
import { CLOCK_MARGIN, parseTaskAnswer, rowsAnswer, savedRounds, waitingRows } from "./in-flight.mjs";
import { isComplete, outsideIssueWork, outsideMerges } from "./outside-issue.mjs";
import { readSaved } from "./owed-items.mjs";
import { ANDROID, appOfLine, DESKTOP, IPHONE } from "./public-release.mjs";
import { findHoldingTags } from "./release-holds.mjs";

const DAY = 86_400_000;
const PAGE = 100;
/** An item is swept daily, so a label older than this was swept long ago. */
const LABELED_WITHIN = 30 * DAY;
/** How long a whole set of lines is left to GitHub: a release comes within a day, and a run every four hours. */
const GITHUB_HAS = 3 * DAY;
const ROUND_SIZE = 20;
/** What the record says of a task filed on request once nothing holds it (docs/task-record.md). */
const READY = /^Waiting for the first mate['’]s go\b/;

const listOf = (value, file) => {
  const rows = Array.isArray(value) ? value : (value.items ?? value.result);
  if (Array.isArray(rows)) return rows;
  // An answer with no rows holds a sentence in place of the list.
  if (value.matching === 0 || value.total === 0 || /^0 items\b/.test(String(rows))) return [];
  throw new Error(`${file} holds no list: read it again`);
};

/** The section a round for waiting tasks works by, which its goal names beside their keys. */
const WAITING_ROUND = "A round for waiting tasks";
const TASK_KEY = /(?<![\w-])[A-Z][A-Z0-9]*-\d+\b/g;

/** When a finished round last looked at each waiting task, by key: the start of the newest one naming it. */
function lookedAt(rows) {
  const looked = new Map();
  for (const { step, status, goal, at } of rows ?? []) {
    if (step !== "round" || status !== "done" || !String(goal).includes(WAITING_ROUND)) continue;
    for (const [key] of goal.matchAll(TASK_KEY)) looked.set(key, Math.max(looked.get(key) ?? 0, at));
  }
  return looked;
}

const WAITS = "sweep-waits-1";
/**
 * Each task's goal, and each task it waits on or its goal names, with when that one closed: no
 * sooner than it became a wait, so one added after it closed still counts as new.
 */
const WAITS_READ = (keys) =>
  [
    `WITH t AS MATERIALIZED (SELECT task_id, key, ' ' || coalesce(goal, '') || ' ' AS goal FROM v_tasks_v1 WHERE key IN (${keys.map((key) => `'${key}'`).join(",")})),`,
    "w AS MATERIALIZED (SELECT task_id, key, closed_reason AS why, closed_at FROM v_tasks_v1)",
    "SELECT key AS task, goal, NULL AS wait, NULL AS why, NULL AS closed_at FROM t",
    "UNION ALL SELECT t.key, NULL, w.key, w.why, max(w.closed_at, l.created_at) FROM t JOIN v_task_links_v1 l ON l.to_task_id = t.task_id AND l.type = 'blocks' JOIN w ON w.task_id = l.from_task_id",
    "UNION ALL SELECT t.key, NULL, w.key, w.why, w.closed_at FROM t JOIN w ON w.task_id <> t.task_id AND instr(t.goal, w.key) AND t.goal GLOB '*[^A-Z0-9]' || w.key || '[^0-9]*'",
  ].join(" ");

/** The items a goal names by number or by their address in `repo`. */
const itemsIn = (text, repo) => new Set([...text.matchAll(/(?:(?<![\w/])#|github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/)(\d+)\b/g)].filter(([, of]) => !of || of === repo).map((match) => Number(match[2])));

/**
 * Which of `tasks` something moved on since a round looked, as `{ reads }` or `{ moved }`: its issue
 * changed, a task or an item it waits on closed, or a release came to hold its work. Whatever a read
 * does not tell counts as moved.
 */
function movedSince(tasks, answers, { repo, looked, open, work, appOf, merges, holding }) {
  const reads = [];
  const want = (file, read) => {
    if (!(file in answers) && !reads.some((each) => each.file === file)) reads.push({ file, ...read });
  };
  want(WAITS, { command: `infinitary-task-axi sql --query "${WAITS_READ(tasks.map(({ key }) => key))}"`, rows: `${WAITS}.jsonl` });
  const fields = (...names) => names.map((name) => `--fields ${name}`).join(" ");
  want("sweep-releases-1", { command: `infinitary-forge-axi read --path '/repos/${repo}/releases?per_page=${PAGE}' ${fields("tag_name", "published_at", "draft", "prerelease")}` });
  if (reads.length) return { reads };
  const rows = answers[WAITS].rows;
  if (!rows) return { moved: new Set(tasks.map(({ key }) => key)) };

  const facts = tasks.map(({ key, numbers }) => {
    const own = rows.filter((row) => row.task === key);
    const named = itemsIn(own.find((row) => row.goal)?.goal ?? "", repo);
    // A title that names no item leaves its goal to say which the task answers.
    const issues = numbers.size ? numbers : named;
    const items = [...named].filter((number) => !issues.has(number));
    const waits = own.filter((row) => row.wait);
    for (const number of [...issues, ...items])
      if (!open.has(number)) want(`sweep-item-${number}`, { command: `infinitary-forge-axi read --path '/repos/${repo}/issues/${number}' ${fields("number", "updated_at", "closed_at")}` });
    for (const { wait, why } of waits) if (why === "merged") want(`sweep-commit-${wait}`, { command: `infinitary-task-axi tasks --key ${wait} --field merge_commit` });
    return { key, issues: [...issues], items, waits };
  });
  if (reads.length) return { reads };

  const itemOf = (number) => open.get(number) ?? answers[`sweep-item-${number}`]?.body ?? answers[`sweep-item-${number}`];
  const releases = listOf(answers["sweep-releases-1"], "sweep-releases-1");
  const published = releases
    .filter((release) => !release.draft && release.published_at)
    .map((release) => ({ tag: release.tag_name, stable: !release.prerelease, at: Date.parse(release.published_at) }));
  /** Whether a release since then is the first, or the first stable one, to hold some of the work. */
  const released = (commits, since) => {
    const fresh = published.filter((release) => release.at >= since);
    if (!fresh.length) return false;
    // A full page that starts later does not say which release came first.
    if (releases.length === PAGE && fresh.length === published.length) return true;
    return commits.some((commit) => {
      const app = commit && appOf(commit);
      // A stable release starts each phone version, and is where work with no known commit shows up.
      if (app !== DESKTOP) return fresh.some((release) => release.stable);
      const tags = holding(commit.commit);
      if (!tags) return true;
      const held = published.filter(({ tag }) => tags.includes(tag));
      return [held, held.filter((release) => release.stable)].some((each) => each.length > 0 && Math.min(...each.map((release) => release.at)) >= since);
    });
  };
  const moved = facts.filter(({ key, issues, items, waits }) => {
    const at = looked.get(key);
    const since = at - CLOCK_MARGIN;
    const changed = (time) => !(Date.parse(time) < since);
    if (!issues.length || issues.some((number) => changed(itemOf(number)?.updated_at))) return true;
    if (waits.some((wait) => wait.closed_at >= at)) return true;
    if (items.map(itemOf).some((item) => !item?.updated_at || (item.closed_at && changed(item.closed_at)))) return true;
    const merged = [
      ...waits.filter((wait) => wait.why === "merged").map(({ wait }) => answers[`sweep-commit-${wait}`]?.value),
      ...[...issues, ...items].filter((number) => merges.has(number)).map((number) => merges.get(number)),
    ];
    const commits = [...issues.flatMap((number) => work.get(number)?.lines ?? []), ...merged.map((commit) => (commit ? { commit, app: null } : null))];
    return released(commits.length ? commits : [null], since);
  });
  return { moved: new Set(moved.map(({ key }) => key)) };
}

/**
 * The reads still to save, or what to ask: `{ reads }` or `{ drop, rounds, rested, unnamed }`.
 * `answers` are the saved ones by file name, `work` is `outsideIssueWork` of main and `appOf` says
 * which app a line's work reaches people through (`appOfLine`), or null when git cannot.
 *
 * `rounds` are the record's rows of earlier rounds (`savedRounds`): a task one looked at is asked
 * about again only once something moved since, and else is in `rested`; without them every task is
 * asked about. `open` are the list's open items, `merges` is `outsideMerges` of main and `holding`
 * gives the release tags that hold a commit, or null when git cannot.
 */
export function sweep(answers, { repo, now, work, appOf = appOfLine, rounds = null, open = [], merges = new Map(), holding = () => null }) {
  const { rows: waiting, read } = waitingRows(answers, "sweep-waiting");
  if (read) return { reads: [read] };
  const thanked = new Set();
  // A day's start, so every read of one sweep asks for the same list.
  const since = `${new Date(now - LABELED_WITHIN).toISOString().slice(0, 10)}T00:00:00Z`;
  for (let page = 1; ; page++) {
    const file = `sweep-released-${page}`;
    if (!(file in answers)) {
      const path = `/repos/${repo}/issues?labels=${RELEASED}&state=closed&since=${since}&per_page=${PAGE}&page=${page}`;
      return { reads: [{ file, command: `infinitary-forge-axi read --path '${path}' --fields number --fields state` }] };
    }
    const rows = listOf(answers[file], file);
    for (const row of rows) if (row.state === "closed") thanked.add(Number(row.number));
    if (rows.length < PAGE) break;
  }

  const drop = [];
  const ready = [];
  const unnamed = [];
  for (const { key, title, waiting: why, status } of waiting) {
    if (status !== "open") continue;
    const numbers = new Set([...String(title).matchAll(/#(\d+)\b/g)].map((match) => Number(match[1])));
    const [number] = numbers;
    if (numbers.size === 1 && thanked.has(number)) {
      drop.push(key);
      continue;
    }
    if (!READY.test(String(why))) continue;
    if (numbers.size !== 1) unnamed.push(key);
    const lines = work.get(number)?.lines ?? [];
    const newest = Math.max(...lines.map((line) => Date.parse(line.committedAt)));
    const whole = numbers.size === 1 && !work.get(number)?.broken && isComplete(lines);
    const apps = whole ? lines.map((line) => appOf(line)) : [];
    // GitHub never answers Android work, and answers iPhone work whenever the App Store offers it.
    const gitHubHas = whole && !apps.includes(ANDROID) && (apps.includes(IPHONE) || now - newest < GITHUB_HAS);
    if (!gitHubHas) ready.push({ key, numbers });
  }
  const looked = lookedAt(rounds);
  const seen = ready.filter(({ key }) => looked.has(key));
  const { reads, moved } = seen.length ? movedSince(seen, answers, { repo, looked, open: new Map(open.map((item) => [item.number, item])), work, appOf, merges, holding }) : {};
  if (reads) return { reads };
  const rested = seen.map(({ key }) => key).filter((key) => !moved.has(key));
  const asked = ready.map(({ key }) => key).filter((key) => !rested.includes(key));
  return {
    drop,
    rounds: Array.from({ length: Math.ceil(asked.length / ROUND_SIZE) }, (_, i) => asked.slice(i * ROUND_SIZE, (i + 1) * ROUND_SIZE)),
    rested,
    unnamed: unnamed.filter((key) => !rested.includes(key)),
  };
}

const shellWord = (word) => `'${String(word).replaceAll("'", `'\\''`)}'`;

/** A saved read by name, or what stands for one that only leaves its task asked about. */
function savedAnswer(dir, file) {
  if (file === WAITS) return rowsAnswer(dir, `${WAITS}.jsonl`);
  try {
    return parseTaskAnswer(readFileSync(join(dir, file), "utf8"), file);
  } catch (error) {
    if (/^sweep-(?:item|commit)-/.test(file)) return {};
    throw error;
  }
}

/** What git says of a commit, or null when it cannot: one this copy does not have, or tags it could not fetch. */
const told = (ask) => {
  try {
    return ask();
  } catch {
    return null;
  }
};

/** The release tags holding a commit, with GitHub's newest tags fetched once. */
function holdingTags() {
  let fetched;
  return (commit) => {
    fetched ??= told(() => execFileSync("git", ["fetch", "-q", "--tags"], { stdio: "ignore" }) ?? true) !== null;
    const found = fetched ? findHoldingTags({ commits: [commit], fetch: false }) : { ok: false };
    return found.ok ? found.tags : null;
  };
}

function main() {
  const { values } = parseArgs({ options: { dir: { type: "string" }, repo: { type: "string" }, ref: { type: "string", default: "origin/main" }, by: { type: "string" } } });
  if (!values.dir || !/^[A-Z][A-Z0-9]*-\d+$/.test(values.by ?? "") || !/^[\w.-]+\/[\w.-]+$/.test(values.repo ?? "")) {
    console.error("Usage: waiting-sweep.mjs --dir DIR --repo OWNER/REPO --by YOUR-KEY [--ref origin/main]\nPrints the next read to save; run it again after each until it prints what to ask for.");
    process.exit(2);
  }
  mkdirSync(values.dir, { recursive: true });
  const answers = {};
  for (const file of readdirSync(values.dir).filter((name) => /^sweep-(?:waiting|released|releases|waits|item|commit)-[\w-]+$/.test(name)))
    answers[file] = savedAnswer(values.dir, file);
  const { reads, drop, rounds, rested, unnamed } = sweep(answers, {
    repo: values.repo,
    now: Date.now(),
    work: outsideIssueWork({ ref: values.ref }),
    appOf: (line) => told(() => appOfLine(line)),
    rounds: savedRounds(values.dir),
    open: readSaved(values.dir, []).open,
    merges: outsideMerges({ ref: values.ref }),
    holding: holdingTags(),
  });
  if (reads) {
    for (const { file, command, rows } of reads) console.log(`${command}${rows ? ` --out ${shellWord(resolve(values.dir, rows))}` : ""} > ${shellWord(join(values.dir, file))}`);
    return;
  }
  for (const key of drop) console.log(`For the first mate: drop ${key}, replaced by ${values.by}`);
  for (const keys of rounds) console.log(`For the first mate: round for ${keys.join(", ")}`);
  if (unnamed.length) console.log(`Waiting tasks whose title does not name one item: ${unnamed.join(", ")}`);
  if (rested.length) console.log(`Waiting tasks nothing moved on since a round looked: ${rested.join(", ")}`);
  if (!drop.length && !rounds.length) console.log("No waiting task to drop or answer.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
