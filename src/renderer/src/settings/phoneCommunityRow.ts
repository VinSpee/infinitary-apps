import type { AddedUpdateAnswer } from "@shared/addedItems";
import * as m from "@shared/i18n/messages.generated";
import type { ShareAskKind, ShareStart } from "@shared/listingShare";
import type { ListedAddAnswer, ListedRow } from "@shared/listings";
import type { CopyChangeAnswer, CopyChangeRequest } from "@shared/sharedCopies";
import { refusalWords, type SharedKind, shareRefusal } from "./communityWords";
import { copyRefusal } from "./copyWords";
import type { PhoneCommunityOpen, PhoneCommunityPictures } from "./phoneCommunityItem";
import type { PhoneCommunityCopy, PhoneCommunityPick } from "./phoneCommunityMine";

/**
 * How one item of the phone's Community stands and what may be pressed on it,
 * for its row (./phoneCommunityPage.ts) and its own page (./phoneCommunityItem.ts) alike.
 */

export type PhoneCommunityPress = {
  kind: "add" | "update" | "turn-on" | "remove" | ShareAskKind | "keep" | "match" | "unlink";
  /** The listing's, the added item's or the made item's own id. */
  id: string;
  item: SharedKind;
  label: string;
  /** What a screen reader hears, naming the item. */
  name: string;
  /** The question that comes first. */
  ask?: { question: string; confirm: string; keep: string };
  /** What Keep to myself, a pick and Unlink ask of the computer, sent as it stands. */
  change?: CopyChangeRequest;
};

/** The answer to a row's last press as the computer gave it; without one, `failed` says why none came. */
export type PhoneCommunitySaid =
  | { kind: "add"; answer: ListedAddAnswer | null; failed?: string }
  | { kind: "update"; answer: AddedUpdateAnswer | null; failed?: string }
  | { kind: "turn-on" | "remove"; answer: unknown; failed?: string }
  | { kind: ShareAskKind; answer: ShareStart | null; failed?: string }
  | { kind: "keep" | "match" | "unlink"; answer: CopyChangeAnswer | null; failed?: string };

/** What stands beside an item: its button, or the word in place of one, and why its last press came to nothing. */
export type PhoneCommunityStands = {
  state?: string;
  error?: string;
  presses: PhoneCommunityPress[];
};

/** `state` stands in the place of a button, and `error` says what is wrong or why its last press came to nothing. */
export type PhoneCommunityRow = PhoneCommunityStands & {
  id: string;
  name: string;
  lines: string[];
  /** How often a shared item was added and what it holds, each on its own. */
  facts?: string[];
  /** A shared panel's; its row is then a tile. */
  pictures?: PhoneCommunityPictures;
  /** The item whose page the row opens; absent on one with none. */
  open?: PhoneCommunityOpen;
  /** How the person's own item stands beside its shared copy. */
  copy?: PhoneCommunityCopy;
  /** A listing's, in the place of its presses. */
  pick?: PhoneCommunityPick;
};

/** How an item of the public list stands with the first mate's computer. */
export function listedStands(
  {
    id,
    kind,
    name,
    mine,
    blocked,
    update,
    added,
  }: Pick<ListedRow, "id" | "kind" | "name" | "mine" | "blocked" | "update" | "added">,
  said: PhoneCommunitySaid | undefined,
): PhoneCommunityStands {
  const state = mine
    ? m.communityMine()
    : blocked
      ? m.settingsPolicyBlocked()
      : added && update === undefined
        ? m.communityAdded()
        : undefined;
  if (state !== undefined) return { state, presses: [] };
  const press: PhoneCommunityPress =
    update === undefined
      ? {
          kind: "add",
          id,
          item: kind,
          label: m.communityAdd(),
          name: m.communityAddNamed({ name }),
        }
      : updatePress(id, kind, name, update);
  return { ...pressError(said), presses: [press] };
}

export function updatePress(
  id: string,
  item: SharedKind,
  name: string,
  version: string,
): PhoneCommunityPress {
  return {
    kind: "update",
    id,
    item,
    label: m.settingsAddedUpdate(),
    name: m.settingsAddedUpdateNamed({ name, version }),
  };
}

/** Why a row's last press came to nothing, or nothing when it did what it says. */
export function pressError(said: PhoneCommunitySaid | undefined): { error?: string } {
  const error = said && pressRefusal(said);
  return error ? { error } : {};
}

function pressRefusal(said: PhoneCommunitySaid): string | undefined {
  switch (said.kind) {
    case "add":
      if (said.answer === null) return m.communityWhyUnfetched();
      return said.answer.state === "refused" ? refusalWords(said.answer.why) : undefined;
    case "update":
      return said.answer === null || said.answer.went === "refused"
        ? m.settingsAddedUpdateFailed()
        : undefined;
    case "turn-on":
    case "remove":
      return said.failed;
    case "keep":
    case "match":
    case "unlink":
      return copyRefusal(said.answer);
    case "share":
    case "bring":
    case "take-back":
      if (said.answer === null) return shareRefusal(null, said.kind);
      return said.answer.started ? undefined : shareRefusal(said.answer, said.kind);
  }
}
