import { hostedPresentation, type PresentationDestination } from "@shared/presentationDestination";
import type { Forge } from "../forge";

/**
 * How a crewmate checks out an existing branch to deliver it (INF-3995): by
 * name, or at its commit where another working copy holds the name.
 */
export function checkOutWords(branch: string): string {
  // i18n-exempt: served to the crewmate in open_change and prepare_change answers, never shown to a person
  return `Check out ${branch} (git switch ${branch}; where another working copy holds it, git switch --detach ${branch})`;
}

export function lowerFirst(words: string): string {
  return words.charAt(0).toLowerCase() + words.slice(1);
}

/** What open_change says of a body on a host whose pushed branch carries no description. */
export function keepsNoDescription(forge: Forge): string {
  // i18n-exempt: served to the crewmate in open_change's answer, never shown to a person
  return `${forge.place ?? "The project's host"} keeps no description for a pushed branch, so body was not published.`;
}

/** Two descriptions alike as a host keeps them: line endings and trailing space aside. */
export function sameDescription(held: string | undefined, body: string): boolean {
  const plain = (text: string) => text.replace(/\r\n?/g, "\n").trimEnd();
  return plain(held ?? "") === plain(body);
}

// A builder's own instructions leave these to the answer that comes back when a story is prepared.
// i18n-exempt: served to a model
const STORY_LEAVES_OUT =
  "no address, clock time, time zone, other project or record of this app. Name a person who must act by their handle there, such as @name, which notifies them.";

/**
 * Who reads a story, from the visibility the host read when it was prepared
 * (INF-2142's approved plan): the crewmate is told the audience it writes for.
 */
export function storyAudience(destination: PresentationDestination): string {
  if (hostedPresentation(destination)) {
    // i18n-exempt: served to a model
    const readers =
      destination.visibility === "public"
        ? "public: anyone can read this story"
        : `${destination.visibility}: everyone with access can read this story, and the project can turn public`;
    // i18n-exempt: served to a model
    return `${destination.fullName} is ${readers}, so it names nothing personal or local: ${STORY_LEAVES_OUT}`;
  }
  return destination.kind === "branch"
    ? // i18n-exempt: served to a model
      `Everyone who can reach the branch where the project lives can read its commits; write them for a stranger, naming nothing personal or local: ${STORY_LEAVES_OUT}`
    : "";
}
