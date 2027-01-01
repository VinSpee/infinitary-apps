import { createHash } from "node:crypto";
import type { ChangePresentationRecord, PresentationPublication } from "@shared/changePresentation";
import type { HostedPresentationDestination } from "@shared/presentationDestination";
import { describe, expect, it } from "vitest";
import { readRecord } from "../../../scripts/careful-review-check.mjs";
import { storyFixture } from "../../../tests/helpers/savedStory";
import {
  NO_MISTAKES_ATTESTATION_PREFIX,
  neutralizePipelineAttestation,
  pipelineAttestationSection,
  presentationAround,
  presentationContentHash,
  presentationRegionMarkers,
  replacePresentationRegion,
} from "../forge";
import { type PriorStoryTask, priorPublishedStory } from "./priorStory";

const TARGET_BRANCH = "inf/existing-pr-branch";
const OTHER_BRANCH = "inf/other-branch";
const TARGET_PR = 1463;
const OTHER_PR = 999;
const OLD_HEAD = "1".repeat(40);
const NEW_HEAD = "2".repeat(40);

const DESTS = {
  "same-public": { host: "github.com", projectId: 101, fullName: "org/repo", visibility: "public" },
  "same-private": {
    host: "github.com",
    projectId: 101,
    fullName: "org/repo",
    visibility: "private",
  },
  "other-project": {
    host: "github.com",
    projectId: 202,
    fullName: "other/repo",
    visibility: "public",
  },
} as const satisfies Record<string, HostedPresentationDestination>;

const BASE_STORY = {
  ...storyFixture(),
  version: 2 as const,
  base: OLD_HEAD,
  head: OLD_HEAD,
  title: "fix: prior title",
};
const CONTENT_HASH = presentationContentHash(BASE_STORY);

type LedgerKind =
  | "none"
  | "prepared-only"
  | "publication-only"
  | "published-target"
  | "published-other-pr"
  | "reconciled-target"
  | "fork-published-target";

type TaskCase = {
  status: "open" | "active" | "done" | "dropped";
  dest: keyof typeof DESTS;
  branch: "target" | "other";
  ledgerKind: LedgerKind;
};

function pub(
  region: string,
  number: number,
  state: PresentationPublication["state"] = "confirmed",
  title?: string,
): PresentationPublication {
  return {
    revision: 1,
    head: OLD_HEAD,
    state,
    region,
    regionHash: createHash("sha256").update(region).digest("hex"),
    contentHash: CONTENT_HASH,
    number,
    ...(title !== undefined ? { title } : {}),
  };
}

function buildTask(id: string, c: TaskCase, stamp: number): PriorStoryTask {
  const closed = c.status === "done" || c.status === "dropped";
  const branch = c.branch === "target" ? TARGET_BRANCH : OTHER_BRANCH;
  const region = `## Why\n\nStory from ${id}.`;
  let presentation: ChangePresentationRecord | undefined;
  if (c.ledgerKind !== "none") {
    const base: ChangePresentationRecord = {
      branch,
      revisions: [{ ...BASE_STORY, taskId: id, destination: DESTS[c.dest] }],
      receipts: [],
    };
    const published =
      c.ledgerKind === "published-target"
        ? pub(region, TARGET_PR, "confirmed", "fix: prior title")
        : c.ledgerKind === "published-other-pr"
          ? pub(region, OTHER_PR, "confirmed", "fix: other pr")
          : c.ledgerKind === "fork-published-target"
            ? pub(region, TARGET_PR, "confirmed")
            : undefined;
    presentation =
      c.ledgerKind === "publication-only"
        ? { ...base, publication: pub(region, TARGET_PR, "uncertain") }
        : c.ledgerKind === "reconciled-target"
          ? { ...base, reconciled: { number: TARGET_PR, region, story: true } }
          : published
            ? {
                ...base,
                ...(c.ledgerKind === "fork-published-target" ? { forkNumber: TARGET_PR } : {}),
                publication: published,
                published,
              }
            : base;
  }
  return {
    id,
    key: `PRJ-${id}`,
    status: c.status,
    branch,
    updatedAt: stamp,
    closedAt: closed ? stamp : null,
    delivery: presentation ? { mode: "direct-pr", presentation } : null,
  };
}

const sameProject = (c: TaskCase) => c.dest !== "other-project";
const isLiveOwner = (c: TaskCase) =>
  (c.status === "open" || c.status === "active") &&
  c.branch === "target" &&
  sameProject(c) &&
  (c.ledgerKind === "publication-only" ||
    c.ledgerKind === "published-target" ||
    c.ledgerKind === "reconciled-target");
const isClosedPublisher = (c: TaskCase) =>
  (c.status === "done" || c.status === "dropped") &&
  c.branch === "target" &&
  sameProject(c) &&
  (c.ledgerKind === "published-target" || c.ledgerKind === "reconciled-target");

const lookup = (tasks: PriorStoryTask[]) =>
  priorPublishedStory({
    currentTaskId: "current-task",
    branch: TARGET_BRANCH,
    number: TARGET_PR,
    destination: DESTS["same-public"],
    tasks,
  });

describe("priorPublishedStory bounded ownership rule", () => {
  const statuses: TaskCase["status"][] = ["open", "active", "done", "dropped"];
  const dests: (keyof typeof DESTS)[] = ["same-public", "same-private", "other-project"];
  const branches: TaskCase["branch"][] = ["target", "other"];
  const ledgerKinds: LedgerKind[] = [
    "none",
    "prepared-only",
    "publication-only",
    "published-target",
    "published-other-pr",
    "reconciled-target",
    "fork-published-target",
  ];

  // Bounded check (goal + docs/forge.md): every single-task state (168) and ordered pair (2,592)
  // adopts a closed same-project publisher iff no other live task holds a ledger for that PR.
  it("enforces the exact ownership rule across every single-task configuration (168 cases)", () => {
    let checked = 0;
    for (const status of statuses) {
      for (const dest of dests) {
        for (const branch of branches) {
          for (const ledgerKind of ledgerKinds) {
            const c: TaskCase = { status, dest, branch, ledgerKind };
            const result = lookup([buildTask("prior-1", c, 100)]);
            checked += 1;
            if (isLiveOwner(c)) {
              expect(result).toEqual({ kind: "active", owner: "PRJ-prior-1" });
            } else if (isClosedPublisher(c)) {
              expect(result.kind).toBe("prior");
              if (result.kind === "prior") {
                expect(result.prior).toMatchObject({ taskId: "prior-1", number: TARGET_PR });
              }
            } else {
              expect(result).toEqual({ kind: "none" });
            }
          }
        }
      }
    }
    expect(checked).toBe(168);
  });

  it("is order-independent and picks the newest qualifying closed task across pairs (2,592 cases)", () => {
    const pairCases: TaskCase[] = [];
    for (const status of ["active", "done", "dropped"] as const) {
      for (const dest of ["same-public", "other-project"] as const) {
        for (const ledgerKind of ledgerKinds.slice(1)) {
          pairCases.push({ status, dest, branch: "target", ledgerKind });
        }
      }
    }
    expect(pairCases).toHaveLength(36);

    let checked = 0;
    for (const first of pairCases) {
      for (const second of pairCases) {
        const older = buildTask("older", first, 100);
        const newer = buildTask("newer", second, 200);
        const forward = lookup([older, newer]);
        expect(forward).toEqual(lookup([newer, older]));
        checked += 2;

        if (isLiveOwner(first) || isLiveOwner(second)) {
          expect(forward).toEqual({
            kind: "active",
            owner: isLiveOwner(second) ? "PRJ-newer" : "PRJ-older",
          });
        } else if (isClosedPublisher(second) || isClosedPublisher(first)) {
          expect(forward.kind).toBe("prior");
          if (forward.kind === "prior") {
            expect(forward.prior.taskId).toBe(isClosedPublisher(second) ? "newer" : "older");
          }
        } else {
          expect(forward).toEqual({ kind: "none" });
        }
      }
    }
    expect(checked).toBe(2592);
  });
});

describe("follow-up region replacement bounded preservation rule", () => {
  // Bounded check (goal + docs/forge.md): across 36 combinations of above/below text,
  // legacy-marker vs markerless prior regions, and unchanged vs edited bodies, replacement
  // preserves surrounding words, neutralizes stray attestations, and guards human edits.
  it("preserves surrounding text, neutralizes stray attestations, and guards human edits (36 cases)", () => {
    const oldTaskId = "closed01";
    const newTaskId = "follow02";
    const attest = (head: string, live: number) =>
      pipelineAttestationSection(head, {
        label: "Demonstrated",
        reason: "Passed live.",
        revision: 1,
        verdict: "go",
        live,
        total: live,
        rows: [],
      });
    const oldAttest = attest(OLD_HEAD, 1);
    const newAttest = attest(NEW_HEAD, 2);
    const newRegion = `## Why\n\nUpdated explanation.\n\n## What changed\n\n- Updated bullet.\n\n${newAttest}`;

    const aboves = ["", "Closes #1463\n\nData script: none", `Maintainer note\n\n${oldAttest}`];
    const belows = ["", "Human footnote below.", `Stray footer\n\n${oldAttest}`];
    const { start, end } = presentationRegionMarkers(oldTaskId);
    const body = `## Why\n\nLine one.\nLine two.\nLine three.\nLine four.\n\n${oldAttest}`;
    const priorRegions = [body, `${start}\n\n${body}\n\n${end}`];

    let checked = 0;
    for (const above of aboves) {
      for (const below of belows) {
        for (const priorRegion of priorRegions) {
          for (const mutation of ["unchanged", "edited-inside"] as const) {
            const hostRegion =
              mutation === "unchanged"
                ? priorRegion
                : priorRegion.replace("Line two.", "Line two edited by human.");
            const hostBody = [above, hostRegion, below].filter(Boolean).join("\n\n");
            checked += 1;

            if (mutation === "unchanged") {
              const replaced = replacePresentationRegion(
                hostBody,
                priorRegion,
                newRegion,
                oldTaskId,
                [priorRegion],
              );
              const outside = presentationAround(replaced, newTaskId, [newRegion]);
              if (!outside) throw new Error("Expected surrounding bounds around newRegion.");
              const finalBody = `${neutralizePipelineAttestation(outside.above)}${newRegion}${neutralizePipelineAttestation(outside.below)}`;
              expect(finalBody).toContain(newAttest);
              expect(finalBody).not.toContain(
                `${NO_MISTAKES_ATTESTATION_PREFIX}{"head_sha":"${OLD_HEAD}"`,
              );
              expect(readRecord(finalBody, NEW_HEAD)).toEqual({
                ok: true,
                live: { verdict: "go", live: 2, total: 2 },
              });
              if (above && !above.includes("no-mistakes"))
                expect(finalBody.startsWith(`${above}\n\n`)).toBe(true);
              if (below && !below.includes("no-mistakes"))
                expect(finalBody.endsWith(`\n\n${below}`)).toBe(true);
              expect(finalBody).not.toContain(start);
              expect(finalBody).not.toContain(end);
            } else {
              expect(() =>
                replacePresentationRegion(hostBody, priorRegion, newRegion, oldTaskId, [
                  priorRegion,
                ]),
              ).toThrow(/Someone edited the generated story/);
              const recovered = replacePresentationRegion(
                hostBody,
                hostRegion,
                newRegion,
                oldTaskId,
                [priorRegion],
              );
              expect(recovered).toContain(newRegion);
              expect(recovered).not.toContain("Line two edited by human.");
              if (above) expect(recovered.startsWith(`${above}\n\n`)).toBe(true);
              if (below) expect(recovered.endsWith(`\n\n${below}`)).toBe(true);
            }
          }
        }
      }
    }
    expect(checked).toBe(36);
  });
});
