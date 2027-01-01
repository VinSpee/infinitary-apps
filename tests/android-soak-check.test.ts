import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { standInPlay } from "../scripts/android-play-handover.ts";
import { STEP_JOB } from "../scripts/android-release-steps.ts";
import { look, print, readPhones, soleBuild } from "../scripts/android-soak-check.ts";

// INF-23272's approved plan, parts soak-check and build start (docs/android/soak-check.md): the hourly look follows a
// build from testers to everyone, halts a public one that must stop, wakes the crew once for each thing, and starts an
// Android build "whenever we submit an ios app review" unless one is on its way.
// INF-24857: once Google shows a rate, one person's crash only tells the crew, a second person halts the build, and a
// build put back is halted again when the rate goes higher.
// INF-24258: phone counts come from Diagnostics' token reader; anything but its 200 answer is a missing reading, a
// version counts only while Play names one build for it, and phones that never told are not phones without a crash.
const HOUR = 3_600_000;
const START = Date.parse("2026-12-30T18:00:00Z");
const PLAY = "/androidpublisher/v3/applications/com.getinfinitary.app";
const REPO = "/repos/infinitary-labs/infinitary-apps";
const JOURNAL = `infinitary-app-store-submission:v1:${"3b".repeat(32)}`;
const BOT = { login: "github-actions[bot]" };

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ENV = {
  GITHUB_REPOSITORY: "infinitary-labs/infinitary-apps",
  GITHUB_TOKEN: "t",
  GITHUB_EVENT_NAME: "schedule",
  ANDROID_PUBLISHER_CREDENTIALS: JSON.stringify({
    client_email: "release@example.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  }),
  ANDROID_COUNTS_TOKEN: "counts-token",
};

type Sent = { task: string; description: string; payload: unknown; creator: { login: string } };

/** Google Play, its reporting service, Diagnostics and GitHub, with build 18 public and build 19 uploaded. */
function setUp(publicName = "18 (0.2.3)") {
  const release = (code: string, name: string) => ({
    name,
    versionCodes: [code],
    status: "completed",
  });
  const play = standInPlay({
    internal: [release("19", "0.3.0")],
    alpha: [release("18", publicName)],
    production: [release("18", publicName)],
  });
  const world = {
    now: START,
    /** Google's crash list: a build that had the crash and its people there, one entry for each build. */
    issues: [] as { build: string; id: string; people: number }[],
    /** Google's crash rate for build 19 and the people it counted with a crash that day, once it shows them. */
    day: null as { rate: string; people: string } | null,
    phones: {
      used: 31,
      toldApi: 29,
      byApi: { "36": 9, "37": 2 },
      toldLastRun: 27,
      crashed: 0,
      frozen: 0,
    },
    diagnosticsUp: true,
    records: [] as Sent[],
    halts: [] as unknown[],
    submissions: [] as number[],
    runs: [] as { step: string; at: number }[],
  };
  const google = (path: string, query: URLSearchParams, body: string) => {
    const day = new Date(world.now - 14 * HOUR);
    const latestEndTime = {
      year: day.getUTCFullYear(),
      month: day.getUTCMonth() + 1,
      day: day.getUTCDate(),
      timeZone: { id: "America/Los_Angeles" },
    };
    if (path.endsWith("/errorIssues:search")) {
      const build = /versionCode = (\d+)/.exec(query.get("filter") ?? "")?.[1];
      return {
        errorIssues: world.issues
          .filter((issue) => issue.build === build)
          .map(({ id, people }) => ({
            name: `apps/com.getinfinitary.app/errorIssues/${id}`,
            type: "CRASH",
            errorReportCount: String(people),
            distinctUsers: String(people),
            // Google names the first version among the reports the filter matched.
            firstAppVersion: { versionCode: build },
          })),
      };
    }
    if (path.endsWith(":query")) {
      const { dimensions, metrics, filter } = JSON.parse(body) as Record<string, string[]>;
      if (path.endsWith("/errorCountMetricSet:query") && !dimensions!.includes("reportType")) {
        throw new Error("Google refuses a count of errors that names no reportType.");
      }
      const value = { userPerceivedCrashRate: world.day?.rate, distinctUsers: world.day?.people }[
        metrics![0]!
      ];
      if (value === undefined) return {};
      const named = {
        versionCode: { int64Value: /\d+/.exec(String(filter))![0] },
        reportType: { stringValue: "CRASH" },
      };
      const row = {
        startTime: latestEndTime,
        dimensions: dimensions!.map((dimension) => ({
          dimension,
          ...named[dimension as keyof typeof named],
        })),
        metrics: [{ metric: metrics![0], decimalValue: { value } }],
      };
      return { rows: [row] };
    }
    return { freshnessInfo: { freshnesses: [{ aggregationPeriod: "DAILY", latestEndTime }] } };
  };
  /** The counts-only reader: its token, and a window that may start at most seven days before its own clock. */
  const diagnostics = (path: string, query: URLSearchParams, headers: Headers) => {
    if (path !== "/_counts/android-soak") return Response.json({}, { status: 404 });
    if (!world.diagnosticsUp || headers.get("authorization") !== "Bearer counts-token") {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    // A minute of the look has passed by the time the question arrives.
    const clock = world.now + 60_000;
    const inside = Number(query.get("start")) >= clock - 7 * 24 * HOUR;
    if (!inside) return Response.json({ error: "invalid version or window" }, { status: 400 });
    return Response.json(world.phones);
  };
  const github = (method: string, path: string, query: URLSearchParams, body: string) => {
    if (path === "/deployments" && method === "POST") {
      world.records.unshift({ ...JSON.parse(body), creator: BOT });
      return { id: world.records.length };
    }
    if (path === "/deployments") return world.records;
    if (path.endsWith("/dispatches")) {
      world.halts.push(JSON.parse(body));
      return null;
    }
    if (path === "/issues") {
      return [{ number: 5, user: BOT, body: `<!-- ${JOURNAL}:record -->\nInfinitary 0.3.0` }];
    }
    if (path === "/issues/5/comments") {
      const event = { schemaVersion: 1, kind: "submission_completed", version: "0.3.0" };
      return world.submissions.map((id) => ({
        id,
        user: BOT,
        body: `<!-- ${JOURNAL}:event -->\n\n\`\`\`json\n${JSON.stringify(event)}\n\`\`\``,
      }));
    }
    const jobs = /^\/actions\/runs\/(\d+)\/jobs$/.exec(path);
    if (jobs) {
      const run = world.runs[Number(jobs[1])]!;
      const completed_at = new Date(run.at).toISOString();
      const name = `Requested Play move · ${STEP_JOB}`;
      return { jobs: [{ name, conclusion: "success", completed_at }] };
    }
    if (path === "/actions/workflows/android-release.yml/runs") {
      const workflow_runs = world.runs.map(({ step, at }, id) => ({
        id,
        run_number: 100 + id,
        display_title: `Infinitary for Android 0.3.0 — move build 19 to ${step}`,
        conclusion: "success",
        created_at: new Date(at).toISOString(),
      }));
      return { total_count: workflow_runs.length, workflow_runs };
    }
    throw new Error(`GitHub was asked ${method} ${path}?${query}`);
  };
  const request = (async (url: string | URL, init?: RequestInit) => {
    const { hostname, pathname, searchParams } = new URL(url);
    const method = init?.method ?? "GET";
    const body = String(init?.body ?? "");
    if (hostname === "oauth2.googleapis.com") return Response.json({ access_token: "g" });
    if (hostname === "playdeveloperreporting.googleapis.com") {
      return Response.json(google(pathname, searchParams, body));
    }
    if (hostname === "diagnostics.getinfinitary.com") {
      return diagnostics(pathname, searchParams, new Headers(init?.headers));
    }
    if (hostname === "api.github.com") {
      const said = github(method, pathname.replace(REPO, ""), searchParams, body);
      return said === null ? new Response(null, { status: 204 }) : Response.json(said);
    }
    const { status, json } = play.answer({ method, path: pathname, query: searchParams }, body)!;
    return new Response(status === 204 ? null : JSON.stringify(json), { status });
  }) as typeof fetch;

  /** Puts build 19 on a track, as android-release.yml's step and Publish do. */
  const give = (track: "alpha" | "production", status = "completed") => {
    const send = (method: string, path: string, body = "{}", query = "") =>
      play.answer({ method, path: `${PLAY}${path}`, query: new URLSearchParams(query) }, body);
    send("POST", "/edits");
    const edit = `/edits/${play.openEdit()}`;
    // Play answered both names for build 25: Play Console's on the testers' track, our workflow's on the public one.
    const name = track === "alpha" ? "19 (0.3.0)" : "0.3.0";
    const releases = [{ name, versionCodes: ["19"], status }];
    send("PUT", `${edit}/tracks/${track}`, JSON.stringify({ releases }));
    send("POST", `${edit}:commit`);
    if (status !== "completed") return;
    play.decide();
    play.publish();
  };
  const said: string[] = [];
  /** One look, `hours` after the last; what it woke the crew for. */
  const lookIn = async (hours: number, env: Record<string, string> = {}) => {
    world.now += hours * HOUR;
    const before = world.records.length;
    await look({ ...ENV, ...env }, { request, now: world.now, log: (line) => said.push(line) });
    return world.records
      .slice(0, world.records.length - before)
      .filter(({ task }) => task === "android-soak-wake" || task === "android-build-start")
      .map(({ description }) => description);
  };
  const testersGetIt = () => {
    give("alpha");
    world.runs.push({ step: "soaking", at: world.now });
  };
  return { world, give, lookIn, testersGetIt, said, request };
}

describe("the hourly look", () => {
  it("takes a good build through the testers' day, its reports and its days in public", async () => {
    const { world, give, lookIn, testersGetIt, said } = setUp();
    expect(await lookIn(0)).toEqual([]);
    testersGetIt();
    // A crash build 18 already had is not new.
    world.issues.push({ build: "18", id: "a1", people: 3 }, { build: "19", id: "a1", people: 3 });
    expect(await lookIn(1)).toEqual([]);
    expect(await lookIn(22)).toEqual([]);
    const card =
      "Android 0.3.0, build 19: the testers' time ended: read their reports and bring the Publish card";
    expect(await lookIn(1)).toEqual([card]);
    expect(await lookIn(1)).toEqual([]);
    expect(await lookIn(0, { BUILD: "19", REPORTS: "none" })).toEqual([]);
    expect(world.records[0]).toMatchObject({ payload: { verdict: "pass", missing: [] } });
    give("production");
    for (let hour = 0; hour < 96; hour++) expect(await lookIn(1)).toEqual([]);
    const later: string[] = [];
    for (let hour = 0; hour < 30; hour++) later.push(...(await lookIn(1)));
    expect(later).toEqual(["Android 0.3.0, build 19: its days in public ended"]);
    expect(world.halts).toEqual([]);
    // Logs and records are public, so neither may say how many phones there are.
    const open = [...said, JSON.stringify(world.records)].join("\n");
    expect(open).not.toMatch(/\b31\b|"used"|crashed/);
  });

  it("halts a public build once for a new crash on two people, and tells the crew", async () => {
    const { world, give, lookIn, testersGetIt } = setUp();
    await lookIn(0);
    testersGetIt();
    await lookIn(1);
    give("production");
    await lookIn(1);
    world.issues.push({ build: "19", id: "b7", people: 2 });
    expect(await lookIn(1)).toEqual([
      "Android 0.3.0, build 19: stop: it was halted for everyone, tell the captain and fix it",
    ]);
    expect(world.halts).toEqual([
      { ref: "main", inputs: { version: "0.3.0", move: "halted", build: "19" } },
    ]);
    // android-release.yml ran the request and Play took it.
    world.runs.push({ step: "halted", at: world.now });
    for (const track of ["alpha", "production"] as const) give(track, "halted");
    expect(await lookIn(1)).toEqual([]);
    expect(world.halts).toHaveLength(1);
  });

  it("tells of one person over Google's rate, halts for a second, and halts again once it is put back and gets worse", async () => {
    const { world, give, lookIn, testersGetIt, request } = setUp();
    await lookIn(0);
    testersGetIt();
    await lookIn(24, { BUILD: "19", REPORTS: "none" });
    give("production");
    await lookIn(1);
    world.issues.push({ build: "19", id: "b7", people: 1 });
    world.day = { rate: "0.0161", people: "1" };
    expect(await lookIn(22)).toEqual([
      "Android 0.3.0, build 19: Google's rate is over its limit and no second person is known, so it was not halted: tell the captain",
    ]);
    expect(await lookIn(1)).toEqual([]);
    expect(world.halts).toEqual([]);
    // One person's share would tell the public how many people there are.
    expect(JSON.stringify(world.records)).not.toMatch(/1\.[67]/);
    const printed = await print(
      { ...ENV, BUILD: "19" },
      { request, now: world.now, log: () => undefined },
    );
    expect(printed).toContain(
      "People known to be affected, new or not: 1 by a crash; 0 by a freeze",
    );
    expect(printed).toContain("Tells and does not stop for: rate:crash\n");

    // Someone else has another crash, so no one crash has two people.
    const halted =
      "Android 0.3.0, build 19: stop: it was halted for everyone, tell the captain and fix it";
    const manual = { GITHUB_EVENT_NAME: "workflow_dispatch" };
    world.issues.push({ build: "19", id: "c2", people: 1 });
    world.day = { rate: "0.032", people: "2" };
    expect(await lookIn(1, manual)).toEqual([halted]);
    const move = (step: "halted" | "resumed", status: string) => {
      world.runs.push({ step, at: world.now });
      for (const track of ["alpha", "production"] as const) give(track, status);
    };
    move("halted", "halted");
    expect(await lookIn(1, manual)).toEqual([]);
    world.now += HOUR;
    move("resumed", "completed");
    for (let hour = 0; hour < 5; hour++) expect(await lookIn(1, manual)).toEqual([]);
    expect(world.halts).toHaveLength(1);
    world.issues[0]!.people = 11;
    world.day = { rate: "0.2", people: "12" };
    expect((await lookIn(1, manual))[0]).toContain(halted);
    expect(world.halts).toHaveLength(2);
    // The records are public.
    expect(JSON.stringify(world.records)).not.toMatch(/"people"|0\.0161|0\.032/);
  });

  it("never passes while Diagnostics does not answer, and wakes the crew after three hours of it", async () => {
    const { world, lookIn, testersGetIt } = setUp();
    await lookIn(0);
    testersGetIt();
    world.diagnosticsUp = false;
    for (const hours of [1, 1, 1]) expect(await lookIn(hours)).toEqual([]);
    expect(await lookIn(1)).toEqual([
      "Android 0.3.0, build 19: a reading has been missing for hours: find out why",
    ]);
    await lookIn(21, { BUILD: "19", REPORTS: "none" });
    expect(world.records[0]).toMatchObject({
      payload: { verdict: "wait", missing: ["no recent phone counts from Diagnostics"] },
    });
  });

  it("counts no phones while Play names two builds for the version", async () => {
    const { world, lookIn, testersGetIt, said } = setUp("18 (0.3.0)");
    await lookIn(0);
    testersGetIt();
    await lookIn(1);
    expect(world.records[0]).toMatchObject({ payload: { verdict: "wait" } });
    expect(said).toContain(
      "Diagnostics could not be read: Google Play does not name build 19 alone for version 0.3.0.",
    );
  });

  it("prints a zero from phones that never told as not known", async () => {
    const { world, lookIn, testersGetIt, request } = setUp();
    await lookIn(0);
    testersGetIt();
    await lookIn(1);
    world.phones = { ...world.phones, toldApi: 0, byApi: { "36": 0, "37": 0 }, toldLastRun: 0 };
    const printed = await print(
      { ...ENV, BUILD: "19" },
      { request, now: world.now, log: () => undefined },
    );
    expect(printed).toContain("Phones that used it: 31; 0 of them told their Android version");
    expect(printed).toContain("after a crash: not known; after a freeze: not known");
  });

  it("starts an Android build when an iPhone version goes to review, unless one is on its way", async () => {
    const { world, lookIn, testersGetIt } = setUp();
    world.submissions.push(700);
    expect(await lookIn(0)).toEqual([]);
    world.submissions.push(810);
    expect(await lookIn(1)).toEqual([
      "An iPhone version went to App Store review and no Android build is on its way",
    ]);
    expect(await lookIn(1)).toEqual([]);
    testersGetIt();
    world.submissions.push(905);
    expect(await lookIn(1)).toEqual([]);
    expect(world.records.map(({ task }) => task)).toContain("android-build-skip");
  });
});

describe("the phone counts", () => {
  // The reader's documented example answer.
  const ANSWER = {
    used: 25,
    toldApi: 9,
    byApi: { "36": 3, "37": 1 },
    toldLastRun: 7,
    crashed: 0,
    frozen: 0,
  };
  const asked = { version: "0.3.0", since: START - 24 * HOUR, now: START };

  /** A reader that gives these answers in turn, noting each question and when it came. */
  const reader = (...answers: (() => Response)[]) => {
    const questions: { url: URL; authorization: string | null; at: number }[] = [];
    const request = (async (url: string | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization");
      questions.push({ url: new URL(url), authorization, at: performance.now() });
      return answers[Math.min(questions.length, answers.length) - 1]!();
    }) as typeof fetch;
    return { request, questions };
  };

  it("asks once with the token, for the version's window of at most seven days", async () => {
    for (const [since, start] of [
      [START - 24 * HOUR, START - 24 * HOUR],
      [START - 30 * 24 * HOUR, START - 167 * HOUR],
    ] as const) {
      const { request, questions } = reader(() => Response.json(ANSWER));
      const counted = await readPhones("counts-token", { ...asked, since }, request);
      expect(counted).toEqual({ at: START, value: ANSWER });
      expect(questions).toHaveLength(1);
      const [{ url, authorization }] = questions as [(typeof questions)[number]];
      expect(url.origin + url.pathname).toBe(
        "https://diagnostics.getinfinitary.com/_counts/android-soak",
      );
      expect(Object.fromEntries(url.searchParams)).toEqual({
        version: "0.3.0",
        start: String(start),
        end: String(START),
      });
      expect(authorization).toBe("Bearer counts-token");
    }
  });

  it("takes counts from no status but 200, asking again only after a 503", {
    timeout: 20_000,
  }, async () => {
    let tried = 0;
    for (let status = 200; status < 600; status++) {
      const empty = status === 204 || status === 205 || status === 304;
      const body = empty ? null : JSON.stringify(ANSWER);
      const { request, questions } = reader(() => new Response(body, { status }));
      const read = readPhones("counts-token", asked, request);
      if (status === 200) await expect(read).resolves.toMatchObject({ value: ANSWER });
      else await expect(read).rejects.toThrow(`Diagnostics answered HTTP ${status}.`);
      expect(questions, String(status)).toHaveLength(status === 503 ? 2 : 1);
      tried++;
    }
    expect(tried).toBe(400);
  });

  it("waits two seconds after a 503 before it asks once more", async () => {
    const { request, questions } = reader(
      () => Response.json({ error: "counts unavailable" }, { status: 503 }),
      () => Response.json(ANSWER),
    );
    await expect(readPhones("counts-token", asked, request)).resolves.toMatchObject({
      value: ANSWER,
    });
    // Node's timers can fire a millisecond early.
    expect(questions[1]!.at - questions[0]!.at).toBeGreaterThanOrEqual(1_999);
  });

  it("takes no counts from an answer of another shape", async () => {
    const bad = [undefined, null, -1, 1.5, "3"];
    const shapes: unknown[] = [null, [], {}, "counts", { ...ANSWER, byApi: null }];
    for (const field of ["used", "toldApi", "toldLastRun", "crashed", "frozen"]) {
      for (const value of bad) shapes.push({ ...ANSWER, [field]: value });
    }
    for (const api of ["36", "37"]) {
      for (const value of bad) shapes.push({ ...ANSWER, byApi: { ...ANSWER.byApi, [api]: value } });
    }
    shapes.push("<!doctype html>");
    for (const shape of shapes) {
      const text = typeof shape === "string" ? shape : JSON.stringify(shape);
      const { request } = reader(() => new Response(text, { status: 200 }));
      await expect(readPhones("counts-token", asked, request), text).rejects.toThrow(
        "Diagnostics answered no counts.",
      );
    }
    expect(shapes).toHaveLength(41);
  });

  it("counts a version only while Play names that build and no other for it, on any track", async () => {
    const builds = [19, 20, 21];
    const tracks = ["internal", "alpha", "production"];
    let tried = 0;
    // One bit for each build on each track, and one for each build carrying this version's name or another.
    for (let on = 0; on < 2 ** 9; on++) {
      for (let named = 0; named < 2 ** 3; named++) {
        const has = (b: number, t: number) => (on >> (b * 3 + t)) & 1;
        const call = async (_method: string, path: string) => {
          const t = tracks.indexOf(path.split("/")[2]!);
          const releases = builds.flatMap((code, b) => {
            if (!has(b, t)) return [];
            const version = (named >> b) & 1 ? "0.3.0" : "0.2.3";
            // Our workflow names a release `0.3.0` and Play Console `25 (0.3.0)`.
            const releaseName = (b + t) % 2 ? `${code} (${version})` : version;
            return [{ releaseName, activeArtifacts: [{ versionCode: code }] }];
          });
          // Play answers a track with no release without a body.
          return releases.length > 0 ? { releases } : null;
        };
        const sharing = builds.filter(
          (_, b) => (named >> b) & 1 && tracks.some((__, t) => has(b, t)),
        );
        const read = soleBuild(call, "0.3.0", "19");
        if (sharing.join() === "19") await expect(read).resolves.toBeUndefined();
        else await expect(read, `${on} ${named}`).rejects.toThrow("alone for version 0.3.0");
        tried++;
      }
    }
    expect(tried).toBe(4096);
  });
});
