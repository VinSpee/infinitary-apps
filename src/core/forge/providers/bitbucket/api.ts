import {
  type ApiProject,
  type ApiRoute,
  apiShapeOf,
  nextPageOf,
  standsForOwnProject,
} from "../../api";
import { ForgeError } from "../../forge";

/**
 * Bitbucket Cloud's gateway policy (`docs/forge.md`, "On Bitbucket"): the
 * GitHub policy's rules in Bitbucket's paths. A read reaches whatever the
 * key may read (no read list). A write under the task's own repository,
 * `/repositories/{workspace}/{repo_slug}/...` by its slugs, goes at once;
 * any other waits on the captain's click. A path that names a repository
 * another way carries it as `repositoryId`. No write deletes the repository
 * itself, as the app's GitHub sign-in cannot delete one. Bitbucket names a
 * page's size `pagelen`, and its next page sits in the answer's `next`.
 */

const SCOPE =
  // i18n-exempt: served to the crewmate in the gateway's answer
  "A read reaches whatever the key may read through the REST API (the part after /2.0); a write to this task's own repository goes at once, and any other waits on the captain's click.";

export const BITBUCKET_PAGE_PARAM = "pagelen";

/** A repository's path as the served words write it. */
const REPOSITORY_PATH = "/repositories/{workspace}/{repo_slug}";

/**
 * The names Bitbucket takes beside a slug: a UUID in braces for the
 * workspace or the repository, `{}` for the workspace of a repository named
 * so, and a repository's slug with `.git` after it.
 */
const NOT_A_SLUG = /^\{|\.git$/i;

function refuse(why: string): never {
  throw new ForgeError("refused", why);
}

/**
 * Parse and check a Bitbucket request for a task whose repository is
 * `project` (its workspace and repository slugs), or null for a task with
 * none; throws `ForgeError("refused")` naming the rule it broke.
 */
export function parseBitbucketApiRequest(
  method: string,
  raw: string,
  project: ApiProject | null,
  bodyBytes = 0,
): ApiRoute {
  const {
    method: verb,
    write,
    segments,
    query,
  } = apiShapeOf(method, raw, bodyBytes, {
    encodedSlash: false,
    scope: SCOPE,
    example: "/repositories/workspace/repo_slug/pullrequests/12",
    pageParam: BITBUCKET_PAGE_PARAM,
  });
  // Decoded, as the host reads it, so an escaped letter names the same place.
  const lead = decodeURIComponent(segments[0] ?? "");
  if (lead.toLowerCase() === "graphql") {
    // i18n-exempt: served to the crewmate in the gateway's answer
    refuse("GraphQL is not available: the gateway sends REST calls only.");
  }
  const inRepository = lead === "repositories" && Boolean(segments[1]) && Boolean(segments[2]);
  const [, workspace = "", slug = "", ...restSegments] = segments;
  const placeholder =
    inRepository && standsForOwnProject([workspace, slug], REPOSITORY_PATH, project !== null);
  if (write && verb === "DELETE" && inRepository && restSegments.every((part) => part === "")) {
    // i18n-exempt: served to the crewmate in the gateway's answer
    refuse("Deleting the repository itself is not available.");
  }
  const named = [workspace, slug].map((name) => decodeURIComponent(name));
  const isProject =
    placeholder ||
    (inRepository &&
      project !== null &&
      named[0]?.toLowerCase() === project.owner.toLowerCase() &&
      named[1]?.toLowerCase() === project.name.toLowerCase());
  const repositoryId =
    inRepository && !isProject && named.some((name) => NOT_A_SLUG.test(name))
      ? `${workspace}/${slug}`
      : undefined;
  const rest = inRepository ? restSegments.join("/") : "";
  const base =
    isProject && project
      ? `/repositories/${encodeURIComponent(project.owner)}/${encodeURIComponent(project.name)}${restSegments.length > 0 ? `/${rest}` : ""}`
      : `/${segments.join("/")}`;
  return {
    method: verb,
    write,
    path: `${base}${query ? `?${query}` : ""}`,
    rest,
    // Bitbucket's API offers no rerun of a pipeline or a step; a start is a new pipeline.
    rerun: false,
    own: isProject,
    ...(repositoryId !== undefined ? { repositoryId } : {}),
  };
}

/**
 * A release file goes to the repository's Downloads, never to an absolute
 * address: `/repositories/{workspace}/{repo_slug}/downloads`.
 */
export function bitbucketReleaseUpload(raw: string, project: ApiProject | null): ApiRoute {
  if (/^https?:\/\//i.test(raw)) {
    // i18n-exempt: served to the crewmate in the gateway's answer
    refuse("A release file goes to the repository's Downloads, not another address.");
  }
  const route = parseBitbucketApiRequest("POST", raw.split("?")[0] ?? raw, project, 0);
  if (route.rest.replace(/\/+$/, "") !== "downloads") {
    refuse(
      // i18n-exempt: served to the crewmate in the gateway's answer
      "Give the release file's place as /repositories/{workspace}/{repo_slug}/downloads. The file goes to that repository's Downloads.",
    );
  }
  return route;
}

/** The file name a Downloads upload stores, after quotes and separators are stripped. */
export function bitbucketDownloadName(file: string): string {
  return (file.split("/").pop() ?? "file").replace(/["\r\n\\/]/g, "") || "file";
}

export function nextBitbucketPagePath(
  link: string | null,
  apiBase: string,
  project: ApiProject | null,
): string | null {
  return nextPageOf(link, apiBase, (method, raw) => parseBitbucketApiRequest(method, raw, project));
}
