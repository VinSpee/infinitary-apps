import { readFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import { isAlphaVersion } from "@shared/semver";
import type { DevicePairing } from "../devices/pairing";
import type { CoreEventSink } from "../events";
import type { HostCapabilities } from "../host";
import { cardConsents } from "../orchestrator/automaticChoice";
import type { CardService } from "../orchestrator/cardService";
import type { DirectionCards } from "../orchestrator/directionCards";
import { type AppPaths, crewmateCardPicturesDir } from "../paths";
import type { ManagedPolicyOwner } from "../policy/managedPolicy";
import type { SharingService } from "../sharing/sharingService";
import type { StandIns } from "../standIns";
import { type CardRowEnding, declaredChoice } from "../storage/cardRowEnding";
import type { CardStore } from "../storage/cardStore";
import type { AppDatabase } from "../storage/db";
import type { TaskService } from "../tasks/taskService";
import { CardLinkInput } from "./cardLinkInput";
import { CardLinkInputStore } from "./cardLinkInputStore";
import { CardLinkStore } from "./cardLinkStore";
import { CardLinks } from "./cardLinks";
import { SHARE_SERVICE_ADDRESS, ShareServiceClient } from "./shareService";

/** The account name on this computer, which a card's words may hold outside a path; none when the system has none. */
function accountName(): string | undefined {
  try {
    return userInfo().username;
  } catch {
    return undefined;
  }
}

/**
 * What a shared card's link says answered it: the label of the button the
 * captain or the app chose, none for any other ending, even one whose
 * reason is spelled like one of its ids; undefined while it is open.
 */
export function answeredWithOf(
  ending: CardRowEnding | undefined,
  actions: Card["actions"],
): { said?: string } | undefined {
  if (ending === undefined) return undefined;
  const id = declaredChoice(ending, actions, ["captain", "host"]);
  const said = actions.find((one) => one.id === id)?.label;
  return said ? { said } : {};
}

/**
 * Cards shared as links on the first mate's computer, started once at boot (docs/card-links.md), and what came in from
 * them, read only by the author's windows (`CardLinkInput`).
 */
export function startHomeCardLinks(options: {
  db: AppDatabase;
  paths: AppPaths;
  emit: CoreEventSink;
  policy: Pick<ManagedPolicyOwner, "current" | "subscribe">;
  tasks: Pick<TaskService, "get">;
  /** `ending` is undefined while the card is open. */
  cardStore: Pick<CardStore, "get" | "ending">;
  supervisor: { cards: Pick<CardService, "setAnsweredListener"> };
  directionCards: Pick<DirectionCards, "owns" | "sync">;
  devices: Pick<DevicePairing, "identity" | "list">;
  homeName: () => string;
  sourceComputer: string;
  /** Its version picks the share service's channel: an alpha build reads the alpha open (`isAlphaVersion`). */
  host: Pick<HostCapabilities, "app" | "linkPreview">;
  sharing: Pick<SharingService, "record">;
  /** A stand-in share service's address, read only in an unpackaged build (`standIns.ts`). */
  standIns: Pick<StandIns, "shareServiceUrl">;
}): { cardLinks: CardLinks; cardLinkInput: CardLinkInput } {
  const { cardStore, devices, directionCards } = options;
  const card = (cardId: string) => cardStore.get(cardId);
  const store = new CardLinkStore(options.db);
  const client = new ShareServiceClient(
    options.standIns.shareServiceUrl || SHARE_SERVICE_ADDRESS,
    fetch,
  );
  const input = new CardLinkInput({
    store: new CardLinkInputStore(options.db),
    links: store,
    client,
    cardKept: (cardId) => card(cardId) !== undefined,
    now: Date.now,
    emit: (counts) => options.emit("inf:card-link-input", counts),
  });
  const links = new CardLinks({
    store,
    client,
    channel: isAlphaVersion(options.host.app.version) ? "alpha" : "stable",
    card,
    answeredWith: (cardId) => answeredWithOf(cardStore.ending(cardId), card(cardId)?.actions ?? []),
    consentOn: (shown) => {
      const record = shown.taskId ? options.tasks.get(shown.taskId) : undefined;
      const { allowance, validationDecision } = cardConsents(record?.delivery, shown.id);
      return allowance || validationDecision;
    },
    disabled: () => options.policy.current().effective.disableCardSharing,
    homeKey: () => devices.identity().key,
    computerNames: () => {
      const account = accountName();
      return [
        options.homeName(),
        options.sourceComputer,
        ...devices.list().map((device) => device.name),
        hostname().replace(/\.local\.?$/i, ""),
        ...(account ? [account] : []),
      ];
    },
    readFile: (taskId, fileName) => {
      try {
        return readFileSync(join(crewmateCardPicturesDir(options.paths, taskId), fileName));
      } catch {
        return undefined;
      }
    },
    ...(options.host.linkPreview ? { drawer: options.host.linkPreview } : {}),
    now: Date.now,
    emit: (view) => {
      options.emit("inf:card-links", view);
      // A link made, ended or forgotten opens or closes its owner connection.
      input.sync();
    },
    created: () => options.sharing.record({ name: "card_link_created", data: {} }),
    shared: (row, copy) => input.shared(row, copy),
    cardsGone: () => input.forgetGoneCards(),
  });
  options.supervisor.cards.setAnsweredListener((answered, said) => {
    void links.answered(answered.id, said);
    if (directionCards.owns(answered.id)) queueMicrotask(() => directionCards.sync());
  });
  options.policy.subscribe(() => options.emit("inf:card-links", links.view()));
  input.sync();
  return { cardLinks: links, cardLinkInput: input };
}
