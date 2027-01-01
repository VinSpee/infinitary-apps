import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Core } from "@core/index";
import { appPathsFor } from "@core/paths";
import { APP_GIT_IDENTITY } from "@core/workspace/git";
import type { Listing } from "@shared/listings";
import { STUB_LOGIN, STUB_USER_ID } from "../e2e/githubStub";
import { listing } from "../e2e/listedItems";
import { startShareForge } from "../e2e/shareForge";

/**
 * What the phone check's person shared, whose two copies then moved apart
 * (docs/listing-share.md, "Linked copies"): the workspace's own git holds
 * their side and a stand-in GitHub, with real repositories on disk, the
 * other. The first mate's computer reads both as it does a person's.
 */
export const PHONE_COPIES = {
  inStep: { kind: "runbook", id: "release-checklist", name: "Release checklist", version: "1.1.0" },
  /** Theirs is a panel, whose own stamp names the task that changed it. */
  yours: { kind: "panel", id: "tide-table", name: "Tide table", version: "1.0.0" },
  theirs: { kind: "runbook", id: "packing-list", name: "Packing list", version: "1.0.0" },
  both: { kind: "runbook", id: "reading-log", name: "Reading log", version: "2.0.0" },
} as const;

/** Shared under a name none of their items has, so Mine asks which one it is; `item` is theirs, changed since. */
export const PHONE_UNMATCHED = {
  id: "budget-tracker",
  name: "Budget tracker",
  version: "1.2.0",
  item: "weekly-budget",
} as const;

/** What Mine says of each change: a turn's report for theirs, a commit's message for the shared one. */
export const PHONE_COPY_WORDS = {
  yours: "The tide table shows the next low water first.",
  theirs: "Add a line for travel adapters",
  bothYours: "The reading log keeps the page each book was left at.",
  bothTheirs: "Sort the finished books by month",
  matched: "The weekly budget keeps a line for fuel.",
} as const;

/** Written inside each changed file, and never to be read on a phone. */
export const PHONE_COPY_INSIDE = "Only the file says this";

const guide = (name: string, more = "") =>
  `Keep the ${name.toLowerCase()} up to date.\n${more && `${more}\n${PHONE_COPY_INSIDE}.\n`}`;

type SharedItem = (typeof PHONE_COPIES)[keyof typeof PHONE_COPIES];

function filesOf({ kind, id, name, version }: SharedItem): Record<string, string> {
  if (kind === "panel")
    return {
      "manifest.json": `${JSON.stringify({ title: name, placement: { x: "left", y: "bottom" } }, null, 2)}\n`,
      "panel.tsx": `export default function Panel() {\n  return <p style={{ margin: 0 }}>${name}</p>;\n}\n`,
    };
  return {
    "runbook.json": JSON.stringify({
      id,
      name,
      description: `Keeps the ${name.toLowerCase()} up to date.`,
      author: "You",
      version,
      crew: { file: "guide.md" },
    }),
    "guide.md": guide(name),
  };
}

/** Seeds both sides before the computer starts; `taskId` made the panel's change. */
export async function seedPhoneCopies(root: string, userData: string, taskId: string) {
  const workspace = appPathsFor(userData).personalWorkspaceDir;
  const forge = await startShareForge(root);
  const { hub } = forge;
  const folder = ({ kind, id }: { kind: string; id: string }) =>
    kind === "panel" ? id : join("runbooks", id);
  const write = (item: { kind: string; id: string }, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      const file = join(workspace, folder(item), path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
  };
  const git = (at: number, ...args: string[]) =>
    execFileSync("git", ["-C", workspace, ...APP_GIT_IDENTITY, ...args], {
      env: { ...process.env, GIT_COMMITTER_DATE: new Date(at).toISOString() },
      stdio: "pipe",
    });
  const turn = (at: number, words: string) => {
    git(at, "add", "--all");
    git(at, "commit", "--quiet", "-m", words);
  };
  const share = (item: { id: string }, version: string, files: Record<string, string>) => {
    const repository = `${STUB_LOGIN}/${item.id}`;
    const { id } = hub.make(repository, { id: STUB_USER_ID, login: STUB_LOGIN });
    const commit = hub.commit(repository, "main", files, `Share ${version}`);
    return { repositoryId: id, commit };
  };
  const listed = (
    { kind, id, name }: { kind: "panel" | "runbook"; id: string; name: string },
    version: string,
    { repositoryId, commit }: ReturnType<typeof share>,
  ) =>
    listing({
      ...{ id, name, kind, repositoryId },
      description: `Keeps the ${name.toLowerCase()} up to date.`,
      author: STUB_LOGIN,
      repository: `https://github.com/${STUB_LOGIN}/${id}`,
      folder: undefined,
      // Behind the one in step, so Find keeps its first rows.
      versions: [
        { version, commit, listedOn: id === PHONE_COPIES.inStep.id ? "2026-12-12" : "2026-12-11" },
      ],
    });

  execFileSync("git", ["init", "--quiet", "--initial-branch=main", workspace]);
  const start = Date.now();
  for (const item of Object.values(PHONE_COPIES)) write(item, filesOf(item));
  turn(start - 24 * 3_600_000, "Set up the workspace");
  const listings: Listing[] = Object.values(PHONE_COPIES).map((item) =>
    listed(item, item.version, share(item, item.version, filesOf(item))),
  );
  listings.push(
    listed(
      { kind: "runbook", ...PHONE_UNMATCHED },
      PHONE_UNMATCHED.version,
      share(PHONE_UNMATCHED, PHONE_UNMATCHED.version, { "guide.md": guide(PHONE_UNMATCHED.name) }),
    ),
  );

  // Git counts whole seconds, so their own changes are dated the second after the shares they follow.
  const later = Date.now() + 1_000;
  const { yours, theirs, both } = PHONE_COPIES;
  const panel = filesOf(yours);
  write(yours, {
    "manifest.json": `${JSON.stringify({ ...JSON.parse(panel["manifest.json"] ?? ""), origin: { taskId } }, null, 2)}\n`,
    "panel.tsx": `${panel["panel.tsx"]}// ${PHONE_COPY_INSIDE}.\n`,
  });
  turn(later, PHONE_COPY_WORDS.yours);
  write(both, { "guide.md": guide(both.name, "Note the page each book was left at.") });
  turn(later, PHONE_COPY_WORDS.bothYours);
  write(
    { kind: "runbook", id: PHONE_UNMATCHED.item },
    { "guide.md": guide("Weekly budget", "Keep a line for fuel.") },
  );
  turn(later, PHONE_COPY_WORDS.matched);
  hub.commit(
    `${STUB_LOGIN}/${theirs.id}`,
    "main",
    { "guide.md": guide(theirs.name, "Pack the travel adapters.") },
    PHONE_COPY_WORDS.theirs,
  );
  hub.commit(
    `${STUB_LOGIN}/${both.id}`,
    "main",
    { "guide.md": guide(both.name, "Sort the finished books by month.") },
    PHONE_COPY_WORDS.bothTheirs,
  );
  return { listings, env: forge.env, close: forge.close };
}

/** How the computer itself holds each shared item, for a journey that asks what a press changed. */
export async function phoneCopiesState(core: Core) {
  const { items, unmatched } = await core.dispatch("inf:settings:listings:copies", [false]);
  const asks = unmatched.map(({ listing: id, none }) => [id, none ? "none" : "asks"]);
  return {
    copies: Object.fromEntries(items.map(({ id, copy }) => [id, copy?.stands ?? "none"])),
    bringing: Object.fromEntries(items.map(({ id, bringing }) => [id, bringing ?? false])),
    /** Which item each listing is linked to, `asks` while Mine asks and `none` once told it is none. */
    links: Object.fromEntries([
      ...items.flatMap(({ id, listing: linked }) => (linked ? [[linked, id]] : [])),
      ...asks,
    ]),
  };
}
