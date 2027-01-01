import { agoShown } from "@shared/ago";
import { formatDate, formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type {
  CopyChange,
  CopyChangeAnswer,
  CopySide,
  LinkedItem,
  SharedCopy,
  UnmatchedListing,
} from "@shared/sharedCopies";
import { bringPress, type MinePress, minePresses, mineStandsLine } from "./communityWords";

/**
 * What Community's Mine says of an item's two copies and which presses it
 * offers (docs/listing-share.md, "Linked copies"), for the window's rows
 * (./CommunityMine.tsx, ./CopyStory.tsx, ./UnmatchedRow.tsx) and the phone's
 * (./phoneCommunityMine.ts) alike.
 */

/** What the first mate's computer can do with a shared copy, which each learned on its own. */
export type CopyReach = {
  /** It brings GitHub's changes into the person's own copy. */
  brings: boolean;
  /** Its new versions keep what changed on GitHub. */
  keepsGitHub: boolean;
};

/** The line a shared item's row and page open with. */
export function copyLine({ version = "", copy }: LinkedItem): string {
  switch (copy?.stands) {
    case "yours":
      return m.communityCopyYours({ version });
    case "theirs":
      return m.communityCopyTheirs({ version });
    case "both":
      return m.communityCopyBoth({ version });
    // A copy that was read tells of its change, however the other one stands.
    case "unread":
      if (copy.yours) return m.communityCopyYours({ version });
      return copy.theirs ? m.communityCopyTheirs({ version }) : m.communityMineShared({ version });
    default:
      return m.communityMineShared({ version });
  }
}

/** Its line then says what changed, so how often it was added stands beside it. */
export const copyChanged = ({ copy }: LinkedItem): boolean =>
  copy?.yours !== undefined || copy?.theirs !== undefined;

/** Where the item stands: which copy changed, or once both are level how many times it was added. */
export const mineLine = (item: LinkedItem): string =>
  item.open === undefined && item.stands === "shared" && copyChanged(item)
    ? copyLine(item)
    : mineStandsLine(item);

/** The presses its row in Mine has. */
export function mineRowPresses(item: LinkedItem, { brings, keepsGitHub }: CopyReach): MinePress[] {
  const { copy } = item;
  const bring = brings ? bringPress(item) : undefined;
  // Nothing of theirs is new, or a first mate from before versions kept GitHub's changes would undo one.
  const behind = copy?.stands === "theirs" || (copy?.theirs !== undefined && !keepsGitHub);
  return [
    ...(bring ? [bring] : []),
    ...minePresses(item).filter(({ ask }) => ask !== "share" || !(bring || behind)),
  ];
}

/** The listing an Unlink takes the item from, once the person said themself that it is this item. */
export const unlinks = ({ copy, listing }: LinkedItem): string | undefined =>
  copy?.chosen ? listing : undefined;

/** What the line cannot vouch for, or null when both copies were read. */
export function readWords({ stands, failed, readAt }: SharedCopy): string | null {
  switch (failed) {
    case "signed-out":
      return m.communityCopySignedOut();
    case "gone":
      return m.communityCopyGone();
    case "unreachable":
      return m.communityCopyUnreachable();
    case undefined:
      if (stands !== "unread") return null;
      return readAt === undefined ? m.communityCopyReading() : m.communityCopyOwnUnread();
  }
}

/** When the shared copy last answered, beside a read that failed since. */
export const lastReadWords = ({ failed, readAt }: SharedCopy, now: number): string | undefined =>
  failed && readAt !== undefined
    ? m.communityCopyLastRead({ ago: agoShown(readAt, now) })
    : undefined;

/** Both sides that changed, each titled only where there are two. */
export function copySides({
  yours,
  theirs,
}: SharedCopy): { id: "yours" | "theirs"; title?: string; side: CopySide }[] {
  return [
    ...(yours
      ? [
          {
            id: "yours" as const,
            ...(theirs ? { title: m.communityCopyYoursSide() } : {}),
            side: yours,
          },
        ]
      : []),
    ...(theirs
      ? [
          {
            id: "theirs" as const,
            ...(yours ? { title: m.communityCopyTheirsSide() } : {}),
            side: theirs,
          },
        ]
      : []),
  ];
}

export const copyFilesWords = ({ files, moreFiles }: CopySide): string =>
  moreFiles > 0
    ? m.communityCopyFilesMore({ files: formatList(files), count: moreFiles })
    : m.communityCopyFiles({ files: formatList(files) });

export const copyDay = ({ at }: CopyChange): string => formatDate(at, { dateStyle: "medium" });

/** Why a change to a link came to nothing, or undefined once it was kept; null is a request that came to nothing. */
export function copyRefusal(answer: CopyChangeAnswer | null): string | undefined {
  if (answer?.done) return undefined;
  return answer?.why === "changed" ? m.communityCopyKeepMoved() : m.communityCopyNotSaved();
}

/** What Mine asks of a listing none of the person's items is linked to. */
export function unmatchedLine({ kind, version, none }: UnmatchedListing): string {
  if (none)
    return kind === "panel"
      ? m.communityMatchNoPanel({ version })
      : m.communityMatchNoRunbook({ version });
  return kind === "panel"
    ? m.communityMatchPanel({ version })
    : m.communityMatchRunbook({ version });
}

/** The items a listing of this kind may be: those with no shared copy yet. */
export const matchable = (
  items: readonly LinkedItem[],
  { kind }: Pick<UnmatchedListing, "kind">,
): LinkedItem[] => items.filter((item) => item.kind === kind && item.listing === undefined);
