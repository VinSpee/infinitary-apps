import { BATCH_CHECK } from "@shared/batches";
import type { ProjectFileChange } from "@shared/projectFiles";
import { projectRunbookId } from "@shared/runbooks";
import { describe, expect, it } from "vitest";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask, type TaskSeed } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { SettleFacts } from "./settleCardFacts";

/**
 * INF-24599: a merge card's facts keep the batch check, the review state, the
 * project files line and the filed work's rows in owners behind `SettleFacts`
 * (docs/testing/settle-facts-owners.md), split out with no behavior lost. Each case is what
 * `SettleFacts` answered before the split.
 */

const NOW = Date.parse("2026-12-30T18:00:00Z");
const HEAD = "5b69b7e32257d7e49adb27d02ea21019ca45d3f4";
const EARLIER = "9c551a6d0b2f4e1a8c3d5b7e9f1a2c4e6b8d0f13";
const BATCH = "https://github.com/octo/meter/pull/40";
type Delivery = Parameters<typeof seedDelivery>[2];

function home(options: object = {}, reviewOpen = false) {
  const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true, now: () => NOW });
  const facts = new SettleFacts(
    { tasks, repos: { get: () => undefined }, ...options } as unknown as CrewSupervisorOptions,
    { now: () => NOW, taskDelivery: () => "queue-pr", reviewOpen: () => reviewOpen },
  );
  return { tasks, facts };
}

function strip(delivery: Delivery, options?: object, reviewOpen?: boolean): string {
  const { tasks, facts } = home(options, reviewOpen);
  seedTask(tasks, { id: "t1", title: "Read the meter", status: "completed", repoId: "meter" });
  seedDelivery(tasks, "t1", { mode: "queue-pr", headSha: HEAD, ...delivery });
  return facts.strip("t1") ?? "";
}

const text = (html = "") =>
  html
    .replace(/<svg.*?<\/svg>/g, "")
    .replace(/<[^>]*>/g, "")
    .trim();

/** One state of the strip: its level, its words in the open and on rest, and the page it links. */
function state(html: string, fact: string) {
  const part = (name: string) =>
    html
      .split(/(?=<span class="inf-foot-(?:state|rest|ref)|<\/p>)/)
      .find((each) => each.includes(`${name}="${fact}"`));
  const shown = part("data-fact");
  const rest = part("data-rest");
  const link = shown?.match(/<a href="([^"]+)"/)?.[1];
  return shown === undefined
    ? undefined
    : {
        level: shown.match(/data-level="(\w+)"/)?.[1],
        words: text(shown),
        ...(rest ? { rest: text(rest) } : {}),
        ...(link ? { link } : {}),
      };
}

describe("a merge card's Batch check state", () => {
  const batch = (
    check: "pending" | "success" | "failure" | null,
    queueStatus?: Delivery["queueStatus"],
    more: Delivery = {},
  ) => {
    const html = strip({
      checks: {
        headSha: HEAD,
        absenceDeclared: false,
        items: [
          { name: "unit-tests", state: "success" },
          ...(check ? [{ name: BATCH_CHECK, state: check }] : []),
        ],
      },
      ...(queueStatus ? { queueStatus } : {}),
      ...more,
    });
    const why = html.match(/<p class="inf-foot-why" data-why="batch">(.*?)<\/p>/)?.[1];
    const history = html.match(/<details class="inf-foot-why" data-history="batch".*?<\/ul>/)?.[0];
    return {
      ...state(html, "batch"),
      ...(why ? { why: text(why), whyLink: why.match(/<a href="([^"]+)"/)?.[1] } : {}),
      ...(history ? { history: text(history) } : {}),
    };
  };
  const words = "In a batch; its checks are running";

  it("draws each place in a batch with its own mark, its words on rest and its link in the open", () => {
    expect(batch("pending", { head: HEAD, kind: "in-batch", words, link: BATCH })).toEqual({
      level: "waiting",
      words: "Batch check in a batch run",
      rest: words,
      link: BATCH,
    });
    expect(batch("pending", { head: HEAD, words })).toEqual({
      level: "waiting",
      words: "Batch check waiting",
      rest: words,
    });
    expect(batch("success")).toEqual({ level: "ok", words: "Batch check passed" });
    expect(batch("failure")).toEqual({ level: "problem", words: "Batch check failed" });
  });

  it("says a held batch's words under the line, with the link to its run", () => {
    const held = "Its batch is held by a rule <where> the project lives";
    expect(batch("pending", { head: HEAD, kind: "paused", words: held, link: BATCH })).toEqual({
      level: "warn",
      words: "Batch check paused",
      why: "Its batch is held by a rule &lt;where&gt; the project lives Open the run",
      whyLink: BATCH,
    });
    expect(batch("pending", { head: HEAD, kind: "paused" })).toEqual({
      level: "warn",
      words: "Batch check paused",
    });
  });

  it("names the one check that failed, whole on rest only where its short name leaves words out", () => {
    const failed = (check: string, whole: string) =>
      batch("failure", { head: HEAD, kind: "failed", words, checks: { check, whole, more: 0 } });
    expect(failed("Code checks", "Batch request · Code checks")).toEqual({
      level: "problem",
      words: "Batch check failed",
      rest: "Batch request · Code checks",
      why: "Code checks failed",
      whyLink: undefined,
    });
    expect(failed("Code checks", "Code checks")).not.toHaveProperty("rest");
    expect(
      batch("failure", { head: HEAD, words, checks: { count: 3, how: "cancelled" } }),
    ).not.toHaveProperty("rest");
  });

  it("links nothing but an https page", () => {
    const link = "javascript:alert(1)";
    expect(batch("pending", { head: HEAD, kind: "in-batch", link })).toEqual({
      level: "waiting",
      words: "Batch check in a batch run",
    });
    expect(batch("failure", { head: HEAD, kind: "failed", words, link }).whyLink).toBeUndefined();
    const sentBack = [{ head: EARLIER, reason: "It broke a test.", at: 1, change: "#31", link }];
    const html = strip({
      checks: { headSha: HEAD, absenceDeclared: false, items: [] },
      queueStatus: { head: HEAD, sentBack },
    });
    expect(html).toContain("<li>#31: It broke a test.");
  });

  it("reads only the version on offer, or the version read while none is on offer", () => {
    const kept = { head: EARLIER, kind: "failed" as const, words, link: BATCH };
    expect(batch("pending", kept)).toEqual({ level: "waiting", words: "Batch check waiting" });
    expect(batch("pending", undefined, { headSha: EARLIER })).toEqual({});
    expect(batch("pending", undefined, { headSha: undefined })).toEqual({
      level: "waiting",
      words: "Batch check waiting",
    });
    expect(batch(null)).toEqual({});
    expect(batch(null, { head: HEAD, words })).toEqual({});
  });

  it("keeps the send-backs of a change that is in line again, or failed again", () => {
    const sentBack = [
      { head: EARLIER, reason: "It broke a test.", at: 1, notRun: ["journeys", "phone"] },
    ];
    const history =
      "Sent back from its batch onceIt broke a test. Never ran there: journeys, phone.";
    expect(batch("pending", { head: HEAD, words, sentBack })).toEqual({
      level: "waiting",
      words: "Batch check waiting",
      rest: words,
      history,
    });
    expect(batch("failure", { head: HEAD, words: "It failed.", sentBack })).toMatchObject({
      why: "It failed.",
      history,
    });
  });

  it("groups the checks that never ran by kind past five, each kind once", () => {
    const history = (notRun: string[]) =>
      batch(null, {
        head: HEAD,
        sentBack: [{ head: EARLIER, reason: "It broke.", at: 1, notRun }],
      }).history;
    const five = ["docs", "journeys", "phone", "probes", "types"];
    expect(history(five)).toBe(
      "Sent back from its batch onceIt broke. Never ran there: docs, journeys, phone, probes, types.",
    );
    expect(history([...five, "windows"])).toBe(
      "Sent back from its batch onceIt broke.6 checks never ran theredocsjourneysphoneprobestypeswindows",
    );
  });
});

describe("a merge card's Review state", () => {
  const review = (delivery: Delivery, open = false) =>
    state(strip({ reviewSha: HEAD, ...delivery }, {}, open), "review");

  it("marks each verdict, with the version it read and its risk on rest", () => {
    expect(review({ reviewVerdict: "pass", reviewRisk: "low" })).toEqual({
      level: "ok",
      words: "Review passed",
      rest: "Passed 5b69b7e\u2003risk low",
    });
    expect(review({ reviewVerdict: "findings", reviewRisk: "medium" })).toEqual({
      level: "warn",
      words: "Review findings",
      rest: "Findings 5b69b7e\u2003risk medium",
    });
    expect(review({ reviewVerdict: "blocked", reviewRisk: "high" })).toEqual({
      level: "problem",
      words: "Review blocked",
      rest: "Blocked 5b69b7e\u2003risk high",
    });
  });

  it("leaves out a version or risk no review named, and ends the sentence before a note", () => {
    const rest = (delivery: Delivery) => review({ reviewVerdict: "findings", ...delivery })?.rest;
    const reviewRiskNote = "Touches the <saved> readings.";
    const note = "Touches the &lt;saved&gt; readings.";
    const reviewSha = undefined;
    expect(rest({})).toBe("Findings 5b69b7e");
    expect(rest({ reviewSha })).toBe("Findings");
    expect(rest({ reviewSha, reviewRisk: "low" })).toBe("Findings\u2003risk low");
    expect(rest({ reviewRiskNote, reviewRisk: "low" })).toBe(
      `Findings 5b69b7e\u2003risk low. ${note}`,
    );
    expect(rest({ reviewRiskNote })).toBe(`Findings 5b69b7e. ${note}`);
    expect(rest({ reviewSha, reviewRiskNote })).toBe(`Findings. ${note}`);
    expect(rest({ reviewSha, reviewRiskNote, reviewRisk: "low" })).toBe(
      `Findings\u2003risk low. ${note}`,
    );
  });

  it("never reads a pass at another version as one that covers the version on offer", () => {
    const pass = { reviewVerdict: "pass" as const, reviewSha: EARLIER };
    const uncovered = "Passed 9c551a6. It does not cover 5b69b7e, the version on offer.";
    expect(review(pass)).toEqual({
      level: "warn",
      words: "Review passed at an earlier version",
      rest: uncovered,
    });
    expect(
      review({ ...pass, unpushed: { pushed: HEAD, head: EARLIER, commits: [EARLIER] } }),
    ).toEqual({
      level: "warn",
      words: "Review passed at a newer version",
      rest: uncovered,
    });
    const same = { [HEAD]: "a1", [EARLIER]: "a1" };
    expect(review({ ...pass, versionTrees: same, versionReadings: same })).toEqual({
      level: "ok",
      words: "Review passed",
      rest: "Passed 9c551a6. It also covers 5b69b7e, the version on offer: the files are the same.",
    });
    expect(review({ ...pass, headSha: undefined })).toMatchObject({ words: "Review passed" });
  });

  it("names the task that earned a pass, never one that earned findings", () => {
    const reviewFrom = { taskId: "t0", key: "SCR-7", title: "Read the meter", proof: false };
    expect(review({ reviewVerdict: "pass", reviewFrom })?.words).toBe("Review passed in SCR-7");
    expect(review({ reviewVerdict: "findings", reviewFrom })?.words).toBe("Review findings");
  });

  it("says a review runs, and shows nothing when none was asked for", () => {
    expect(review({}, true)).toEqual({ level: "waiting", words: "Review open" });
    expect(review({})).toBeUndefined();
  });

  it("says what the author's record names for someone else's pull request", () => {
    const theirs = (record: object | undefined, more: Delivery = {}, open = false) => {
      const checkTarget = {
        id: "rev-1787",
        kind: "github",
        host: "github.com",
        owner: "octo",
        name: "meter",
        number: 1787,
        headSha: HEAD,
        author: { id: "9919", handle: "octo-crew" },
        ...(record ? { authorRecord: record } : {}),
      } as unknown as Delivery["checkTarget"];
      const forgeAccounts = () => [{ key: "gh", host: "github.com", user: "583231", createdAt: 1 }];
      return state(strip({ checkTarget, ...more }, { forgeAccounts }, open), "review");
    };
    const live = { verdict: "go", live: 6, total: 7 };
    expect(theirs({ head: HEAD, liveValidation: live })).toEqual({
      level: "ok",
      words: "Review passed",
      rest: "@octo-crew's Infinitary record at 5b69b7e says review passed and live validation go, 6 of 7 live. The app shows words from the pull request's description; it cannot confirm them.",
    });
    expect(theirs({ head: HEAD })?.rest).toContain("live validation , 0 of 0 live.");
    const earlier = {
      level: "warn",
      words: "Review passed at an earlier version",
      rest: "@octo-crew's Infinitary record names 9c551a6, not 5b69b7e, the version on offer. The app shows words from the pull request's description; it cannot confirm them.",
    };
    expect(theirs({ head: EARLIER })).toEqual(earlier);
    expect(theirs({ head: EARLIER }, { headSha: undefined })).toEqual(earlier);
    expect(theirs(undefined)).toEqual({ level: "waiting", words: "Review none recorded" });
    expect(theirs(undefined, {}, true)?.words).toBe("Review open");
    const pass = { reviewVerdict: "pass" as const, reviewSha: EARLIER };
    expect(theirs({ head: HEAD }, pass)?.rest).toContain("says review passed");
    expect(theirs({ head: EARLIER }, pass)?.rest).toContain("It does not cover 5b69b7e");
    expect(theirs({ head: HEAD }, { ...pass, reviewSha: HEAD })?.rest).toBe("Passed 5b69b7e");
  });
});

describe("a merge card's project files line", () => {
  const line = (
    files: [path: string, change: ProjectFileChange["change"]][],
    options: object = {},
    repoId: string | undefined = "meter",
  ) => {
    const { tasks, facts } = home(options);
    const seed: TaskSeed = { id: "t1", title: "Reword the rule", status: "completed" };
    seedTask(tasks, { ...seed, ...(repoId ? { repoId } : {}) });
    const projectFiles = files.map(([path, change]) => ({ path: `.infinitary/${path}`, change }));
    seedDelivery(tasks, "t1", {
      mode: "queue-pr",
      headSha: HEAD,
      changeLines: { head: HEAD, base: EARLIER, added: 4, deleted: 1, at: NOW, projectFiles },
    });
    const html = facts.strip("t1") ?? "";
    const drawn = html.match(/<div class="inf-foot-files" data-project-files>(.*?)<\/div>/)?.[1];
    return [...(drawn ?? "").matchAll(/<p [^>]*>([^<]*)<\/p>/g)].map((each) => each[1]);
  };
  const manifest = {
    name: "Release",
    firstmate: "firstmate.md",
    crew: [{ file: "crew.md" }, { file: "review.md" }],
    skills: "skills//",
  };
  const projectRunbooks = {
    projectOf: (id: string) => (id === "meter" ? { id: "p1", name: "Harbour" } : undefined),
    folderOf: (id: string) =>
      id === projectRunbookId("meter", "release") ? { manifest } : undefined,
  };

  it("names a rule by its name, and what the change does to it", () => {
    const fileRules = (repoId: string) =>
      repoId === "meter"
        ? [
            { name: "Outside intake", source: { key: "intake" } },
            { name: "", source: { key: "triage" } },
            { name: "By hand" },
          ]
        : [];
    const rules = (options: object, repoId?: string) =>
      line(
        [
          ["rules/audit.json", "add"],
          ["rules/intake.json", "edit"],
          ["rules/nightly.json", "edit"],
          ["rules/nightly.md", "edit"],
          ["rules/old.md", "remove"],
          ["rules/triage.md", "edit"],
        ],
        options,
        repoId,
      );
    const said = (intake: string) => [
      "Merging adds the audit rule, turned off.",
      `Merging changes the ${intake} rule's name or times.`,
      "Merging changes the nightly rule's prompt and its name or times.",
      "Merging removes the old rule.",
      "Merging changes the triage rule's prompt.",
    ];
    expect(rules({ fileRules })).toEqual(said("Outside intake"));
    expect(rules({})).toEqual(said("intake"));
  });

  it("names a changed runbook's parts once each, in one order", () => {
    const parts = (...files: string[]) =>
      line(
        files.map((file) => [`runbooks/release/${file}`, "edit"]),
        { projectRunbooks },
      );
    expect(
      parts(
        "a-note.txt",
        "crew.md",
        "firstmate.md",
        "review.md",
        "runbook.json",
        "skills/tag/SKILL.md",
        "skills.txt",
      ),
    ).toEqual([
      "Merging changes the Release runbook's first-mate guide, crew sections, skills, manifest and other files.",
    ]);
    expect(parts("review.md")).toEqual(["Merging changes the Release runbook's crew sections."]);
    expect(line([["runbooks/deploys/crew.md", "edit"]], { projectRunbooks })).toEqual([
      "Merging changes the deploys runbook's other files.",
    ]);
  });

  it("names no project where the app knows none for the repository", () => {
    const added = (options: object) =>
      line(
        [
          ["runbooks/deploys/runbook.json", "add"],
          ["panels/deploys/manifest.json", "add"],
        ],
        options,
      );
    expect(added({ projectRunbooks })).toEqual([
      "Merging adds the deploys runbook to Harbour; it arrives off.",
      "Merging adds the deploys panel to Harbour; it arrives off.",
    ]);
    expect(added({})).toEqual([
      "Merging adds the deploys runbook to this project; it arrives off.",
      "Merging adds the deploys panel to this project; it arrives off.",
    ]);
  });

  it("names a panel by the title and project its own repository's folder holds", () => {
    const view = (id: string, folder: string, title: string) => ({
      repository: { id },
      folder,
      title,
      project: { name: "Quay" },
    });
    const views = () => [
      view("other", "status", "Other status"),
      view("meter", "deploys", "Deploys"),
      view("meter", "status", "Live status"),
    ];
    const changed = (change: ProjectFileChange["change"]) =>
      line([["panels/status/manifest.json", change]], {
        projectPanels: { views },
        projectRunbooks,
      });
    expect(changed("edit")).toEqual([
      "Merging changes the Live status panel; a version that asks to read or do more waits for your Allow.",
    ]);
    expect(changed("remove")).toEqual(["Merging removes the Live status panel."]);
    expect(changed("add")).toEqual(["Merging adds the Live status panel to Quay; it arrives off."]);
  });
});

describe("the filed work's rows on a merge card", () => {
  it("orders the rows by what holds the merge, then as filed, and words each by its record", () => {
    const { tasks, facts } = home();
    seedTask(tasks, { id: "t1", title: "Read the meter", status: "completed" });
    const file = (id: string, seed: Partial<TaskSeed> = {}) => {
      seedTask(tasks, { id, title: `Task <${id}>`, status: "queued", ...seed });
      tasks.graph.linkFound(id, "t1", true);
    };
    const later = { startPolicy: "on-request" as const };
    file("backlog-1", later);
    file("backlog-2", later);
    file("queued");
    file("working", { status: "running" });
    file("deferred", { ...later, blockedBy: ["t1"] });
    file("after", { blockedBy: ["t1"] });
    file("held");
    tasks.graph.link("held", "t1", "blocks", "host");
    file("closed");
    tasks.close("closed", { status: "dropped", reason: "discarded", actor: "captain" });

    const html = facts.followupNotice("t1") ?? "";
    expect(html).toMatch(
      /^<div class="inf-followups" data-followups><div class="inf-followups-k">Filed while working on this<\/div><div class="inf-followup" /,
    );
    const rows = [
      ...html.matchAll(
        /<div class="inf-followup" data-followup="(\w+)" title="([^"]*)">(.*?)<\/div>/g,
      ),
    ];
    const free = "It does not hold this merge up.";
    const key = (id: string) => tasks.get(id)?.key;
    expect(rows.map(([, kind, title, row]) => [kind, title, text(row)])).toEqual([
      [
        "hold",
        "This merge waits on it. Merge is refused until it closes, or until the wait is removed or your words pass it.",
        `${key("held")}Task &lt;held&gt;must close first`,
      ],
      [
        "after",
        `It waits for this to merge, then starts. ${free}`,
        `${key("after")}Task &lt;after&gt;starts once this merges`,
      ],
      [
        "deferred",
        `It waits for this to merge, then for your Start. ${free}`,
        `${key("deferred")}Task &lt;deferred&gt;after this merges, waits for your Start`,
      ],
      [
        "working",
        `A crewmate is working on it. ${free}`,
        `${key("working")}Task &lt;working&gt;working`,
      ],
      [
        "queued",
        `It starts by itself when nothing holds it. ${free}`,
        `${key("queued")}Task &lt;queued&gt;queued`,
      ],
      [
        "backlog",
        `It waits for your word to start. ${free}`,
        `${key("backlog-1")}Task &lt;backlog-1&gt;backlog`,
      ],
      [
        "backlog",
        `It waits for your word to start. ${free}`,
        `${key("backlog-2")}Task &lt;backlog-2&gt;backlog`,
      ],
    ]);
    expect(rows.map(([row]) => row.includes("<svg"))).toEqual([true, ...Array(6).fill(false)]);
  });

  it("draws no rows for a task with nothing open filed under it", () => {
    const { tasks, facts } = home();
    seedTask(tasks, { id: "t1", title: "Read the meter", status: "completed" });
    expect(facts.followupNotice("t1")).toBeUndefined();
  });
});
