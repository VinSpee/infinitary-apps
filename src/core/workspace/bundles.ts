import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pipeline } from "node:stream/promises";
import { git } from "./git";
import { NO_LAZY_FETCH } from "./localFetch";

/** The settings by which git takes a project for a partial clone, in lower case as git lists them. */
const PROMISOR_SETTING = /^(extensions\.partialclone|remote\..*\.(promisor|partialclonefilter))$/m;

/**
 * Work that crosses between two Macs as a git bundle over the connection
 * (docs/helper.md, "Its working copies"), never through where the project
 * lives: a task's branch, before the home's own git reads it, and the
 * commit a closed task's work was kept in, before the computer that ran it
 * deletes its working copy. One side bundles a ref, leaving out the commits
 * the other says it has; the other checks the bundle's digest and that all
 * it needs is here, and moves the ref into place (`takeBundle`).
 */

export type MadeBundle = {
  /** Where the ref points; null when it does not exist. */
  sha: string | null;
  /** The bundle written, absent when the other side has that commit already. */
  bundle?: { size: number; sha256: string };
};

/**
 * Writes `ref` to `file` as a bundle that leaves out what `have` reaches,
 * of the commits this repository has. No bundle when `have` already reaches
 * the ref's commit.
 */
export async function bundleRef(
  repoDir: string,
  ref: string,
  have: readonly string[],
  file: string,
): Promise<MadeBundle> {
  const sha = await commitOf(repoDir, ref);
  if (!sha) return { sha: null };
  const known: string[] = [];
  for (const commit of have) if (await commitOf(repoDir, commit)) known.push(commit);
  const missing = Number.parseInt(
    await git(repoDir, ["rev-list", "--count", sha, ...(known.length ? ["--not", ...known] : [])]),
    10,
  );
  if (!missing) return { sha };
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await rm(file, { force: true });
  // With a pack bitmap git also leaves out a file that only an older commit
  // holds, which a partial clone on the other side may never have downloaded
  // and then finds only by its slow check (`takeIntoPartialClone`).
  await git(repoDir, [
    "-c",
    "pack.useBitmaps=false",
    "bundle",
    "create",
    "--quiet",
    file,
    ref,
    ...known.map((c) => `^${c}`),
  ]);
  return { sha, bundle: { size: (await stat(file)).size, sha256: await sha256Of(file) } };
}

/**
 * Takes a bundle into this repository: its digest first, then git's own
 * check that this repository has every commit it leaves out, then `from`
 * fetched to `to`, which must then point at `sha`. A partial clone takes it
 * by `takeIntoPartialClone` where that can prove it whole. Throws, changing
 * nothing that is not fetched, when any of it fails.
 */
export async function takeBundle(
  repoDir: string,
  file: string,
  expected: { size: number; sha256: string },
  from: string,
  to: string,
  sha: string,
): Promise<void> {
  const size = (await stat(file)).size;
  if (size !== expected.size || (await sha256Of(file)) !== expected.sha256)
    throw new Error("The bundle that arrived is not the one that was sent.");
  if (!(await takeIntoPartialClone(repoDir, file, to, sha))) {
    await git(repoDir, ["bundle", "verify", "--quiet", file]);
    await git(repoDir, [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      file,
      `+${from}:${to}`,
    ]);
  }
  if ((await commitOf(repoDir, to)) !== sha)
    throw new Error(`${to} does not point at ${sha} after the bundle was fetched.`);
}

/**
 * Takes a bundle into a partial clone at the cost of what arrived; false,
 * with `to` as it was, when this is not such a clone or the arrival is not
 * proven whole, and git's own verify and fetch decide instead.
 *
 * In a partial clone those two list every object the remote ever sent, and
 * read each one once a brought commit names a file never downloaded here:
 * half an hour in a project of 24 million objects. They then accept a
 * missing object the remote promised. This asks more of less: every commit
 * the bundle leaves out is whole down to this repository's refs, and every
 * object from `sha` down to those commits is here, with nothing missing.
 */
async function takeIntoPartialClone(
  repoDir: string,
  file: string,
  to: string,
  sha: string,
): Promise<boolean> {
  // Git's fetch refuses to move a branch some folder has checked out, and `update-ref` would not.
  if (to.startsWith("refs/heads/")) return false;
  const settings = await git(repoDir, ["config", "--name-only", "--list"]);
  if (!PROMISOR_SETTING.test(settings)) return false;
  // `git bundle unbundle` never reads a person's own ask to check each object's form.
  if (/^(fetch|transfer)\.fsckobjects$/m.test(settings)) return false;
  const packed = `${file}.packed`;
  try {
    const { lines, end } = await bundleHeader(file);
    const leftOut = lines.flatMap((line) => /^-([0-9a-f]+)/.exec(line)?.[1] ?? []);
    const whole = (input: string[], ...not: string[]) =>
      git(repoDir, ["rev-list", "--objects", "--quiet", "--stdin", ...not], {
        env: NO_LAZY_FETCH,
        input: input.map((line) => `${line}\n`).join(""),
      });
    if (leftOut.length) await whole(leftOut, "--not", "--all");
    // A header that names no commit it leaves out spares `unbundle` the slow verify, whose
    // question the walk above answered. Git still downloads the older text of a file the
    // pack holds only as a change to it, and that download would start git's own maintenance,
    // which reads the project's whole history and is the app's to run (`gitCleanup.ts`).
    await writeFile(
      packed,
      `${lines.filter((line) => !line.startsWith("-")).join("\n")}\n\n`,
      "latin1",
    );
    await pipeline(
      createReadStream(file, { start: end }),
      createWriteStream(packed, { flags: "a" }),
    );
    await git(repoDir, ["-c", "maintenance.auto=false", "bundle", "unbundle", packed]);
    await whole([sha, ...leftOut.map((commit) => `^${commit}`)]);
    await git(repoDir, ["update-ref", to, sha]);
    return true;
  } catch {
    return false;
  } finally {
    await rm(packed, { force: true });
  }
}

/** A bundle's lines before its pack, and the byte its pack starts at. */
async function bundleHeader(file: string): Promise<{ lines: string[]; end: number }> {
  let text = "";
  for await (const chunk of createReadStream(file, { encoding: "latin1" })) {
    text += chunk;
    const blank = text.indexOf("\n\n");
    if (blank >= 0) return { lines: text.slice(0, blank).split("\n"), end: blank + 2 };
  }
  throw new Error("The bundle has no pack.");
}

export async function commitOf(repoDir: string, ref: string): Promise<string | null> {
  try {
    return (await git(repoDir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) || null;
  } catch {
    return null;
  }
}

export function sha256Of(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}
