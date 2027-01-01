import type { IntegrationScope, PlaceFacts } from "@shared/writeAsk";
import type { ApiDialect } from "../forge/api";
import { ordinaryChange, type ScreenedCall } from "./providers/forgeRoutes";

/**
 * What one Allow for this task covers for each kind (docs/integrations.md,
 * "The rules"; INF-2993, and INF-7339 piece 1 for a forge's changes). An
 * action with no scope of its own is covered whole on its connection
 * (`IntegrationActionSpec.scope`).
 */

/** The scope of an action whose kind names no narrower place. */
export const WHOLE_ACTION: IntegrationScope = { key: "", words: "any input" };

/**
 * A path segment that could leave the place it seems to be in: a dot
 * segment, an escaped dot (which a URL reads as one) or a backslash.
 */
const UNSAFE_SEGMENT = /^\.{1,2}$|%2e|%5c|\\/i;
/** An escaped slash: only a GitLab project's id holds one, as its encoded path. */
const ESCAPED_SLASH = /%2f/i;

/**
 * The path's segments without its query or fragment, and whether any is
 * unsafe; `encodedAt` is the one segment that may hold an escaped slash.
 */
function segments(path: string, encodedAt?: number): { parts: string[]; unsafe: boolean } {
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  const parts = bare.split("/").filter((part, index) => index > 0 || part !== "");
  return {
    parts,
    unsafe: parts.some(
      (part, index) =>
        UNSAFE_SEGMENT.test(part) || (index !== encodedAt && ESCAPED_SLASH.test(part)),
    ),
  };
}

function bare(path: string): string {
  const head = path.split(/[?#]/, 1)[0] ?? "";
  return head.startsWith("/") ? head : `/${head}`;
}

/** The methods that change something; any other only reads. */
const CHANGES = new Set(["POST", "PATCH", "PUT", "DELETE"]);

/**
 * A REST call through a forge's sign-in (GitHub, GitHub Enterprise, GitLab
 * or Bitbucket), placed by its project: the repository (`/repos/{owner}/{repo}`,
 * Bitbucket's `/repositories/{workspace}/{repo}`, or Bitbucket Data
 * Center's `/projects/{KEY}/repos/{slug}` under any of its APIs, in lower
 * case) or the GitLab project (`/projects/{id}`).
 *
 * A read covers the same method anywhere in the project (INF-2993). A change
 * takes one of four places (INF-7339 piece 1, the captain's pick "Adds and
 * changes inside the same place; removals ask separately"): any POST, PATCH
 * or PUT inside the project; any DELETE inside it; the project's own path
 * with this method; or, for a path outside a project or with a segment that
 * could leave one, that path exactly as written without its query.
 *
 * Its place facts name the project as the container, and an ordinary add or
 * change (`ordinaryChange`) is declared screenable by its method.
 *
 * The keys inside a project start with a word no key before INF-7339 had,
 * so an allowance kept under an older key never covers a call it did not
 * cover then.
 */
export function forgeScope(kind: ApiDialect): (input: unknown) => IntegrationScope {
  const place = FORGE_PLACES[kind];
  return (input) => {
    const { method = "GET", path } = input as { method?: string; path: string };
    const { parts, unsafe } = segments(path, place.encodedAt);
    const found = unsafe ? undefined : place.of(parts);
    const removes = method === "DELETE";
    if (!CHANGES.has(method)) {
      // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
      if (found)
        return { key: `${method} ${found.base}`, words: `${method} requests to ${found.said}` };
      const exact = bare(path);
      // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
      return { key: `${method} ${exact}`, words: `${method} requests to ${exact}` };
    }
    if (!found) {
      const exact = bare(path);
      // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
      return {
        key: `${method} ${exact}`,
        words: `${method} requests to ${exact}`,
        place: { size: "outside", path: exact, removes },
      };
    }
    const inside = found.rest.filter((part) => part !== "").join("/");
    const facts = (size: PlaceFacts["size"]): PlaceFacts => ({
      size,
      container: found.name,
      path: inside,
      removes,
    });
    // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
    if (inside === "")
      return {
        key: `project ${method} ${found.base}`,
        words: `${method} requests to ${found.said} itself`,
        place: facts("container"),
      };
    // i18n-exempt: a scope's key, only compared, and its English words, served to the crew
    return removes
      ? {
          key: `removals ${found.base}`,
          words: `removals in ${found.said}`,
          place: facts("removals"),
        }
      : {
          key: `changes ${found.base}`,
          words: `adds and changes in ${found.said}`,
          place: facts("changes"),
          ...(ordinaryChange(input as ScreenedCall, inside) ? { screen: { method } } : {}),
        };
  };
}

/**
 * A project found in a path: `base` is its own path as keys compare it,
 * `name` how the host names it, `said` how a scope's words name it, and
 * `rest` the segments after it.
 */
type FoundProject = { base: string; name: string; said: string; rest: string[] };

/** A repository by its owner and name, under the root its host names repositories by. */
function repository(root: string, owner: string, repo: string, rest: string[]): FoundProject {
  const name = `${owner}/${repo}`.toLowerCase();
  return { base: `/${root}/${name}`, name, said: name, rest };
}

/** Each kind's own place in a REST path: a repository, or a project by its id. */
const FORGE_PLACES: Record<
  ApiDialect,
  {
    /** The one segment that may hold an escaped slash. */
    encodedAt?: number;
    of: (parts: string[]) => FoundProject | undefined;
  }
> = {
  github: {
    of: ([root, first, second, ...rest]) => {
      if (root !== "repos" || !first || !second) return undefined;
      return repository("repos", first, second, rest);
    },
  },
  gitlab: {
    encodedAt: 1,
    of: ([root, first, ...rest]) => {
      if (root !== "projects" || !first) return undefined;
      const id = first.toLowerCase();
      let name = id;
      try {
        name = decodeURIComponent(id);
      } catch {
        // An id that does not decode is named as written.
      }
      return { base: `/projects/${id}`, name, said: `project ${name}`, rest };
    },
  },
  bitbucket: {
    of: ([root, first, second, ...rest]) => {
      if (root !== "repositories" || !first || !second) return undefined;
      return repository("repositories", first, second, rest);
    },
  },
  // `/rest/{api}/{version}/projects/{KEY}/repos/{slug}`, or `/users/{slug}` for `~slug`, a person's own project keyed by their user slug.
  "bitbucket-data-center": {
    of: ([rest, api, version, root, owner, repos, slug, ...after]) => {
      if (rest !== "rest" || !api || !version || repos !== "repos" || !owner || !slug)
        return undefined;
      if (root !== "projects" && root !== "users") return undefined;
      return repository("projects", root === "users" ? `~${owner}` : owner, slug, after);
    },
  },
};

/** Who a calendar change notifies, by `send_updates`. */
const NOTIFIES: Record<string, string> = {
  none: "notifying nobody",
  all: "notifying every guest",
  externalOnly: "notifying guests outside your organization",
};

export function calendarScope(input: unknown): IntegrationScope {
  const { calendar = "primary", send_updates = "none" } = input as {
    calendar?: string;
    send_updates?: string;
  };
  return {
    key: JSON.stringify([calendar, send_updates]),
    words: `events in the ${calendar} calendar, ${NOTIFIES[send_updates] ?? send_updates}`,
  };
}

export function recipientsScope(input: unknown): IntegrationScope {
  const { to, cc = [] } = input as { to: string[]; cc?: string[] };
  const all = [...new Set([...to, ...cc].map((address) => address.trim().toLowerCase()))].sort();
  return { key: JSON.stringify(all), words: `messages to ${all.join(", ")}` };
}

/**
 * A name in a yes's words. It is whatever someone in the service wrote, and
 * the words are read on the card and by the agents, so it is one line inside
 * quotes it cannot close; undefined when nothing of it is left to show.
 */
export function quotedName(name: string | undefined): string | undefined {
  const shown = name
    ?.replace(/[\p{C}\p{Z}\s]+/gu, " ")
    .replace(/["“”„«»<>`]/g, "'")
    .trim()
    .slice(0, 100);
  return shown ? `"${shown}"` : undefined;
}

/** A place in a yes's words, by its id and the name someone in the service gave it. */
export function namedPlace(id: string, name?: string): string {
  const shown = quotedName(name);
  return shown ? `${shown} (${id})` : id;
}

/**
 * A Google Chat message, by the one space or the one person it goes to. A
 * space counts with the name the captain was shown, since a call may name an
 * id falsely and is refused only as it sends: a yes to that name must not
 * cover the same id under its own.
 */
export function chatScope(input: unknown): IntegrationScope {
  const { space, person = "" } = input as {
    space?: { id: string; name: string };
    person?: string;
  };
  if (space)
    return {
      key: JSON.stringify([space.id, space.name]),
      // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
      words: `messages to the space ${namedPlace(space.id, space.name)}`,
    };
  const email = person.toLowerCase();
  // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
  return { key: email, words: `messages to ${email}` };
}

/**
 * A change to one Google Doc or Sheet, by its Drive id: one allowance
 * covers one document or one spreadsheet (INF-6447, as a calendar's covers
 * one calendar).
 */
export function googleFileScope(
  kind: "document" | "spreadsheet",
): (input: unknown) => IntegrationScope {
  return (input) => {
    const { id } = input as { id: string };
    // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
    return { key: id, words: `the ${kind} ${id}` };
  };
}

/** A new Google Doc or Sheet, by the Drive folder it is made in: the top of My Drive when none is named. */
export function newGoogleFileScope(
  kind: "document" | "spreadsheet",
): (input: unknown) => IntegrationScope {
  return (input) => {
    const { folder } = input as { folder?: string };
    return {
      key: folder ?? "",
      // i18n-exempt: a scope's English words, which the crew is told and a card's task line quotes
      words: folder ? `new ${kind}s in the Drive folder ${folder}` : `new ${kind}s in My Drive`,
    };
  };
}
