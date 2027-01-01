import * as m from "@shared/i18n/messages.generated";
import type {
  CopyChange,
  CopyChangeRequest,
  LinkedItem,
  SharedCopy,
  UnmatchedListing,
} from "@shared/sharedCopies";
import { minePage } from "./communityWords";
import {
  type CopyReach,
  copyChanged,
  copyDay,
  copyFilesWords,
  copySides,
  lastReadWords,
  matchable,
  mineLine,
  mineRowPresses,
  readWords,
  unlinks,
  unmatchedLine,
} from "./copyWords";
import { addsWords } from "./listedAddsWords";
import {
  type PhoneCommunityPress,
  type PhoneCommunityRow,
  type PhoneCommunitySaid,
  pressError,
} from "./phoneCommunityRow";

/**
 * The rows of the phone's Mine (docs/ios.md, "Community"): what the person
 * made with how its two copies stand, and each listing that waits to be told
 * which item it is, in the words and with the presses the window has.
 */

/** One change, in the words of the task or the commit that made it. */
type PhoneCopyChange = {
  words: string;
  day: string;
  by?: string;
  /** The commit on GitHub, opened in the phone's browser. */
  link?: { label: string; name: string; url: string };
  /** The task that made it, opened on this phone. */
  task?: { id: string; key: string; name: string };
};

export type PhoneCommunityCopy = {
  /** What the row's line cannot vouch for, and when the shared copy last answered. */
  notes?: string[];
  /** What opens in place, never what is in a file. */
  changed?: {
    label: string;
    name: string;
    sides: {
      id: "yours" | "theirs";
      title?: string;
      changes: PhoneCopyChange[];
      /** Stands in for changes nothing kept describes. */
      none?: string;
      more?: string;
      files: string;
    }[];
  };
  keep?: PhoneCommunityPress;
  /** What other people proposed on GitHub. */
  proposed?: { label: string; url: string };
};

/** Which of the person's items a listing is, asked with every item it may be and None of these. */
export type PhoneCommunityPick = {
  name: string;
  /** What stands chosen now. */
  shown: string;
  choices: { id: string; label: string; chosen: boolean; press: PhoneCommunityPress }[];
};

type Said = Record<string, PhoneCommunitySaid>;

export function madeRow(
  item: LinkedItem,
  reach: CopyReach,
  said: Said,
  now: number,
): PhoneCommunityRow {
  const { kind, copy, adds, open } = item;
  const id = `mine-${kind}-${item.id}`;
  const page = minePage(item);
  const told = copy && open === undefined ? copyOf(item, copy, now) : undefined;
  const presses = mineRowPresses(item, reach);
  const listing = unlinks(item);
  return {
    id,
    name: item.name,
    lines: [mineLine(item)],
    ...(adds && open === undefined && copyChanged(item) ? { facts: [addsWords(adds)] } : {}),
    ...(told && Object.keys(told).length > 0 ? { copy: told } : {}),
    ...(page && { open: page }),
    ...pressError(said[id]),
    presses: [
      ...presses.map(({ ask, label, name }) => ({
        kind: ask,
        id: item.id,
        item: kind,
        label,
        name,
      })),
      ...(presses.length > 0 && listing !== undefined
        ? [
            {
              ...linkPress("unlink", { kind, id: item.id }, { act: "match", listing, item: null }),
              label: m.communityUnlink(),
              name: m.communityUnlinkNamed({ name: item.name }),
            },
          ]
        : []),
    ],
  };
}

function copyOf({ kind, id, name }: LinkedItem, copy: SharedCopy, now: number): PhoneCommunityCopy {
  const { stands, yours, proposed } = copy;
  const notes = [readWords(copy), lastReadWords(copy, now)].filter(
    (one) => typeof one === "string",
  );
  const sides = copySides(copy);
  return {
    ...(notes.length > 0 ? { notes } : {}),
    ...(sides.length > 0
      ? {
          changed: {
            label: m.communityCopyWhat(),
            name: m.communityCopyWhatNamed({ name }),
            sides: sides.map(({ side, ...one }) => ({
              ...one,
              changes: side.changes.map(changeOf),
              ...(side.changes.length === 0 ? { none: m.communityCopyNoWords() } : {}),
              ...(side.moreChanges > 0
                ? { more: m.communityCopyMoreChanges({ count: side.moreChanges }) }
                : {}),
              files: copyFilesWords(side),
            })),
          },
        }
      : {}),
    ...(stands === "yours" && yours
      ? {
          keep: {
            ...linkPress(
              "keep",
              { kind, id },
              { act: "keep", item: { kind, id }, seen: yours.seen },
            ),
            label: m.communityCopyKeep(),
            name: m.communityCopyKeepNamed({ name }),
          },
        }
      : {}),
    ...(proposed
      ? {
          proposed: {
            label: m.communityCopyProposed({ count: proposed.count }),
            url: proposed.url,
          },
        }
      : {}),
  };
}

function changeOf(change: CopyChange): PhoneCopyChange {
  const { words, by, url, task } = change;
  return {
    words,
    day: copyDay(change),
    ...(by === undefined ? {} : { by: m.communityByAuthor({ author: by }) }),
    ...(url === undefined
      ? {}
      : {
          link: {
            label: m.communityCopyOnGitHub(),
            name: m.communityCopyOnGitHubNamed({ words }),
            url,
          },
        }),
    ...(task ? { task: { id: task.id, key: task.key, name: `${task.key} ${task.title}` } } : {}),
  };
}

/** The phone sends `change` as it stands, so what a press means is decided here alone. */
const linkPress = (
  press: "keep" | "match" | "unlink",
  { kind, id }: Pick<LinkedItem, "kind" | "id">,
  change: CopyChangeRequest,
) => ({ kind: press, id, item: kind, change });

export function unmatchedRow(
  listing: UnmatchedListing,
  items: readonly LinkedItem[],
  said: Said,
): PhoneCommunityRow {
  const { kind, name, none } = listing;
  const id = `unmatched-${kind}-${listing.listing}`;
  const choice = (value: string, label: string, item: string | null) => ({
    id: value,
    label,
    chosen: item === null && none === true,
    press: {
      ...linkPress(
        "match",
        { kind, id: listing.listing },
        { act: "match", listing: listing.listing, item },
      ),
      label,
      name: label,
    },
  });
  return {
    id,
    name,
    lines: [unmatchedLine(listing)],
    ...pressError(said[id]),
    presses: [],
    pick: {
      name: m.communityMatchNamed({ name }),
      shown: none ? m.communityMatchNone() : m.communityMatchChoose(),
      choices: [
        ...matchable(items, listing).map((item) => choice(`item-${item.id}`, item.name, item.id)),
        choice("none", m.communityMatchNone(), null),
      ],
    },
  };
}
