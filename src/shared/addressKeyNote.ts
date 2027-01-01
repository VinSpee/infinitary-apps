import { escapeHtml } from "./cardBodyMarkup";
import { cardWordsMark, englishOf, type Said, said, saidMark } from "./i18n/said";

/**
 * The note that tells a person to replace a key an earlier version saved with
 * a project's address (docs/saved-data/project-addresses.md, "Telling the
 * person"). App copy, never a model's, each run a saved fact (docs/i18n.md,
 * "Saved facts"). It names projects and hosts, never any part of a sign-in.
 */

/** The first release whose saved addresses hold no sign-in. */
const ADDRESSES_KEPT_CLEAN_SINCE = "0.8.25";

/** One project whose address held a key. */
export type AddressKeyFound = {
  project: string;
  /** Where the key signs in, as `forgePlace` names it; null when its address names no host. */
  place: string | null;
  /** The folder's own git settings still hold the key. */
  inFolder: boolean;
};

const paragraph = (...facts: Said[]) => `<p>${facts.map((fact) => saidMark(fact)).join(" ")}</p>`;

const row = ({ project, place }: AddressKeyFound) =>
  `<li>${escapeHtml(project)}${place ? ` <span class="inf-muted">${escapeHtml(place)}</span>` : ""}</li>`;

/** The note for the projects found, one at least: its title, its body, and the English its record keeps. */
export function addressKeyNote(found: readonly [AddressKeyFound, ...AddressKeyFound[]]): {
  title: string;
  body: string;
  answer: string;
} {
  const [first, ...others] = found;
  const copies = said("projectsAddressKeyCopies", { version: ADDRESSES_KEPT_CLEAN_SINCE });
  const many = others.length > 0;
  const title = many
    ? said("projectsAddressKeyTitleMany", { count: found.length })
    : said("projectsAddressKeyTitle", { project: first.project });
  const replace =
    many || !first.place
      ? said("projectsAddressKeyReplaceEach")
      : said("projectsAddressKeyReplace", { place: first.place });
  const folder = !found.some(({ inFolder }) => inFolder)
    ? []
    : [said(many ? "projectsAddressKeyFolderMany" : "projectsAddressKeyFolder")];
  const which = many
    ? said("projectsAddressKeyMany")
    : said(first.inFolder ? "projectsAddressKeyInFolder" : "projectsAddressKeyWasSaved", {
        project: first.project,
      });
  const list = many ? `<ul>${found.map(row).join("")}</ul>` : "";
  const english = (...facts: Said[]) => `<p>${escapeHtml(facts.map(englishOf).join(" "))}</p>`;
  return {
    title: englishOf(title),
    body: `${cardWordsMark([title])}${
      many ? `${paragraph(which)}${list}${paragraph(copies)}` : paragraph(which, copies)
    }${paragraph(replace, ...folder)}`,
    answer: `${english(which)}${list}${english(copies)}${english(replace, ...folder)}`,
  };
}
