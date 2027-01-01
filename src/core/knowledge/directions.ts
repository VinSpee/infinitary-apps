import type {
  KnowledgeDirection,
  KnowledgeDirectionChange,
  KnowledgeDirectionChanged,
  KnowledgeDirectionConfirmed,
  KnowledgeDirectionHeard,
  KnowledgeDirectionRead,
  KnowledgeDirectionRef,
  KnowledgeDirectionRow,
  KnowledgeDirections,
  KnowledgeDirectionUntil,
} from "@shared/knowledge";
import { servedUntil, standsAsYes } from "@shared/knowledge";
import type {
  KnowledgeDirectionArgs,
  KnowledgeDirectionAsk,
  KnowledgeDirectionsArgs,
} from "@shared/knowledgeReadArgs";
import type { AppDatabase } from "../storage/db";
import type {
  DirectionAsk,
  DirectionRevision,
  DirectionRow,
  DirectionWaiting,
  KnowledgeStore,
  MarkedDirection,
} from "../storage/knowledgeStore";
import {
  canonical,
  clean,
  EVERYWHERE_SCOPE,
  evenSpacing,
  type KnowledgeActor,
  MAX,
  PRIVATE_SCOPE,
  refuse,
  WINDOW,
} from "./access";
import { pageOf } from "./browse";
import type { KnowledgeHandle } from "./knowledgeService";

/**
 * Standing directions (primitives/standing-directions.md): the captain's
 * instructions and the crew's advice, kept in their own tables beside the
 * knowledge collection and never a search candidate. Every turn receives
 * the complete set that applies to it; the captain's window and the first
 * mate's app_change change them through one path. The service lends this
 * owner its one store.
 */

/**
 * The captain scope's name where directions are listed (INF-1217): it
 * applies in every project, and only the first mate reads it, never a
 * crewmate (`StandingDirections.visible`). The Knowledge panel's Project
 * filter, rows and inspector say the same in the window's language
 * (`directionScopeName`, `src/panels/knowledge/words.ts`).
 */
export const CAPTAIN_SCOPE_NAME = "First mate only";

/**
 * The everywhere scope's name where directions are listed (#395): the first
 * mate and every crewmate read it, in every project or none, a project added later
 * included (`StandingDirections.visible`). The Knowledge panel says the same
 * in the window's language (`directionScopeName`,
 * `src/panels/knowledge/words.ts`).
 */
// i18n-exempt: served to the first mate and crew, which stays English; the window names it from the catalog
export const EVERYWHERE_SCOPE_NAME = "Everywhere";

/**
 * The fewest characters of a bare direction id that may name it, as agents
 * shorten a long id the way they shorten a commit's (INF-9366: a 36-character
 * id named by its first 8 was not found, and a duplicate was saved). A short
 * id (`d-` and six characters) is exactly this long, so it is always named whole.
 */
export const DIRECTION_ID_START_MIN = 8;

/** Which direction a cited id names, or why none: the refusal words a read and a change share. */
export type DirectionIdMatch =
  | { ok: true; id: string }
  | { ok: false; why: "missing" | "ambiguous" | "unavailable"; text: string };

/**
 * The row a cited bare id names among `rows`: its whole id, or else the one
 * that starts with it when the start is at least `DIRECTION_ID_START_MIN`
 * long. A current direction wins over a retired one, so a retired namesake
 * never makes a start ambiguous.
 */
function matchId(rows: readonly DirectionRow[], bare: string): DirectionIdMatch {
  if (rows.some((row) => row.id === bare)) return { ok: true, id: bare };
  const hits =
    bare.length >= DIRECTION_ID_START_MIN ? rows.filter((row) => row.id.startsWith(bare)) : [];
  const current = hits.filter((row) => !row.retired);
  const named = current.length > 0 ? current : hits;
  const [only] = named;
  if (only && named.length === 1) return { ok: true, id: only.id };
  if (named.length > 1)
    // i18n-exempt: a refusal served to an agent, never shown to a person
    return {
      ok: false,
      why: "ambiguous",
      text: `d:${bare} starts more than one direction: ${named
        .map((row) => `d:${row.id}`)
        .sort()
        .join(", ")}. Name the whole id.`,
    };
  return { ok: false, why: "missing", text: missingDirection(bare) };
}

/** What a read or change naming no direction is told: read first, never add again. */
// i18n-exempt: a refusal served to an agent, never shown to a person
function missingDirection(bare: string): string {
  return `No direction d:${bare} exists. Read your standing directions for its whole d: id, or a start of it of ${DIRECTION_ID_START_MIN} characters or more, and change that one; never add it again.`;
}

/**
 * Who stands behind a change, which the request itself never says: the
 * dispatcher and the app's own owners pass it beside the change.
 */
export type DirectionBy = {
  /** The person's click on a card that showed these exact words, or their own change in the window. */
  confirm?: Omit<KnowledgeDirectionConfirmed, "at">;
  /** When the captain gave the cited words, where the record says; without it they count as given now. */
  heardAt?: number;
  /** When the click an agent cites was made: it gives no yes once anything newer answered its words. */
  clickedAt?: number;
  /** The app's own retirement, at the end the confirmed words named. */
  host?: true;
  /** The card that asks for the person's yes to words the first mate says came from them. */
  ask?: string;
};

/** The one card that asks about a change to a confirmed direction. */
export function directionCardId(id: string): string {
  return `app-direction-${id}`;
}

/** A direction's words, reach and end as one text: what the person confirmed or left as guidance. */
function wordsKey(row: {
  text: string;
  scope: string;
  until?: KnowledgeDirectionUntil | undefined;
}): string {
  return canonical({
    text: evenSpacing(row.text),
    scope: row.scope,
    until: row.until?.taskId ?? null,
  });
}

/**
 * What an earlier build's direction is now, read off where its words were
 * heard: absent for a revision saved before that was kept, null for one the
 * first mate saved on its own judgment.
 */
export type DirectionJudge = (
  row: KnowledgeDirectionRow,
  heard: MarkedDirection["heard"],
) => KnowledgeDirectionConfirmed | "ask" | "guidance";

export class StandingDirections {
  /** Each project's applying directions while one synchronous read shares them (`readProjection`). */
  private projection: Map<string, KnowledgeDirectionRow[]> | undefined;

  constructor(private readonly handle: KnowledgeHandle) {}

  /**
   * One synchronous read shares each project's applying directions, as the
   * merge question reads them once for every approved change in a pass
   * (`TaskService.readProjection`).
   */
  readProjection<T>(read: () => T): T {
    if (this.projection) return read();
    this.projection = new Map();
    try {
      return read();
    } finally {
      this.projection = undefined;
    }
  }

  /** A committed write or purge: a projection's held directions no longer read as stored. */
  forget(): void {
    this.projection?.clear();
  }

  /**
   * Carry only the remaining active directions before any agent starts.
   * There is no archive or old revision import. Once kept, the old tables
   * are removed. A quit between databases retries the same current rows;
   * a conflicting destination stops startup rather than losing a direction.
   */
  carry(db: AppDatabase): void {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'memories'").get()) return;
    const rows = db
      .prepare(`SELECT id, scope, content AS text, origin,
      created_at AS createdAt, updated_at AS updatedAt
      FROM memories WHERE kind = 'preference' AND status = 'active' ORDER BY created_at, id`)
      .all() as Omit<DirectionRow, "revision" | "retired">[];
    if (rows.length) {
      const store = this.handle.open();
      store.transaction(() => {
        for (const row of rows) {
          const next: DirectionRow = { ...row, revision: 1, retired: false };
          const previous = store.directions().find((entry) => entry.id === row.id);
          if (previous) {
            if (canonical(previous) !== canonical(next))
              throw new Error(
                "A standing direction conflicts with Knowledge. No original direction was removed.",
              );
          } else {
            // Carried from before heard marks were kept, so it reads that way.
            store.saveDirection(
              next,
              "publish",
              "Carried from the active direction at notes retirement.",
              null,
              { unmarked: true },
            );
          }
        }
      });
    }
    db.transaction(() => db.exec("DROP TABLE memory_revisions; DROP TABLE memories;"))();
  }

  /** Full authoritative set, never shortened to a search or formatting budget. */
  standing(actor: KnowledgeActor): KnowledgeDirectionRow[] {
    return this.handle
      .open()
      .directions()
      .filter((row) => !row.retired && this.visible(actor, row))
      .map((row) => this.row(row));
  }

  /**
   * Every current direction's words, whatever its scope or project: what the
   * awake question reads, since a computer's sleep belongs to no one project
   * (`awakeChoice.ts`).
   */
  every(): string[] {
    return this.handle
      .open()
      .directions()
      .filter((row) => !row.retired)
      .map((row) => this.row(row).text);
  }

  /**
   * The directions that apply to one project's work, First mate only ones
   * included: what the computer question reads (`computerChoice.ts`). The
   * First mate only ones otherwise reach only the first mate.
   */
  applying(repoId: string): KnowledgeDirectionRow[] {
    const held = this.projection?.get(repoId);
    if (held) return [...held];
    const crew: KnowledgeActor = { kind: "crewmate", taskId: "", repoId };
    const rows = this.handle
      .open()
      .directions()
      .filter((row) => !row.retired && (row.scope === PRIVATE_SCOPE || this.visible(crew, row)))
      .map((row) => this.row(row));
    this.projection?.set(repoId, rows);
    return [...rows];
  }

  /** A paged browser view of the authoritative directions. */
  page(args: KnowledgeDirectionsArgs): KnowledgeDirections {
    return this.handle.browsing((store) => {
      const scope = args.scope === "all" ? "all" : this.scope(args.scope);
      const query = args.query?.trim().toLocaleLowerCase() ?? "";
      const all = (store?.directions() ?? [])
        .filter((row) => !row.retired)
        .filter((row) => this.known(row.scope))
        .filter((row) => scope === "all" || row.scope === scope)
        .filter((row) => !query || row.text.toLocaleLowerCase().includes(query))
        .sort(
          (a, b) =>
            Number(b.origin === "captain-turn") - Number(a.origin === "captain-turn") ||
            b.updatedAt - a.updatedAt ||
            a.id.localeCompare(b.id),
        );
      const { rows, page } = pageOf(all, args.page);
      return {
        state: "ready",
        scope,
        page,
        total: all.length,
        rows: rows.map((row) => this.row(row)),
      };
    });
  }

  /**
   * The direction a cited id names for this actor (`matchId`): only the
   * directions it may read are matched, so a start never reveals another's.
   */
  resolveId(cited: string, actor: KnowledgeActor = WINDOW): DirectionIdMatch {
    const bare = cited.trim().replace(/^d:/, "");
    const found = this.handle.browsing((store) =>
      matchId(
        (store?.directions() ?? []).filter(
          (row) => this.known(row.scope) && this.visible(actor, row),
        ),
        bare,
      ),
    );
    return "ok" in found ? found : { ok: false, why: "unavailable", text: found.reason };
  }

  /**
   * A new direction's id: short, as `d-` and six characters, and never the
   * whole id or the start of one already kept, so every start stays unique.
   */
  newId(): string {
    const id = this.handle.browsing((store) => this.freshId(store?.directions() ?? []));
    // A collection that cannot be read checks nothing here; the change refuses a duplicate.
    return typeof id === "string" ? id : this.handle.newId("d");
  }

  private freshId(rows: readonly DirectionRow[]): string {
    let id = this.handle.newId("d");
    while (rows.some((row) => row.id.startsWith(id))) id = this.handle.newId("d");
    return id;
  }

  /**
   * The directions a card body names, as its links show them (docs/
   * knowledge.md, "Directions a card names"), in the order asked. An id is
   * matched as `resolveId` matches it, among only what the reader may see;
   * one that names nothing, or more than one, is left out.
   */
  refs(
    asks: readonly KnowledgeDirectionAsk[],
    actor: KnowledgeActor = WINDOW,
  ): KnowledgeDirectionRef[] | { state: "unavailable"; reason: string } {
    return this.handle.browsing((store) => {
      const rows = (store?.directions() ?? []).filter(
        (row) => this.known(row.scope) && this.visible(actor, row),
      );
      return asks.flatMap((asked): KnowledgeDirectionRef[] => {
        const named = matchId(rows, asked.id.slice("d:".length));
        const row = named.ok && rows.find((entry) => entry.id === named.id);
        if (!store || !row) return [];
        const history = asked.revision ? store.directionHistory(row.id) : [];
        const read = history.find((entry) => entry.revision === asked.revision);
        const { id, scope, scopeName, authority } = this.row(
          // A revision for a project removed since is named as the direction is now.
          read && this.known(read.scope) ? { ...row, scope: read.scope, origin: read.origin } : row,
        );
        return [
          {
            asked,
            id,
            scope,
            scopeName,
            authority,
            revision: read?.revision ?? row.revision,
            text: read?.text ?? row.text,
            revised: history.some(
              (entry) => read && entry.revision > read.revision && entry.op === "revise",
            ),
            retired: row.retired,
          },
        ];
      });
    });
  }

  read(args: KnowledgeDirectionArgs, actor: KnowledgeActor = WINDOW): KnowledgeDirectionRead {
    return this.handle.browsing((store): KnowledgeDirectionRead => {
      const row = store?.directions().find((entry) => entry.id === args.id);
      if (!store || !row || !this.known(row.scope) || !this.visible(actor, row))
        return { state: "missing" };
      const history = store.directionHistory(row.id);
      const { rows, page } = pageOf(history, args.page);
      return {
        state: "ready",
        direction: {
          ...this.row(row),
          retired: row.retired,
          createdAt: row.createdAt,
          history: rows.map(({ heard, until, confirmed, paused: _paused, ...revision }) => ({
            ...revision,
            ...replaced(revision, history),
            ...(heard ? { heard } : {}),
            ...(until ? { until } : {}),
            ...(confirmed ? { confirmed } : {}),
          })),
          page,
          total: history.length,
        },
      };
    });
  }

  /**
   * One change to a standing direction, the app action catalog's `direction`
   * line (`inf:knowledge:direction:set`): the captain's window and the first
   * mate's app_change ask it alike, through the dispatcher's one path, which
   * checks who may and writes the feed line (INF-638, the captain: "why not
   * just give first mate a tool to freely read and write standing
   * directions, and then rely on the agent's judgment on when/how to do
   * it?"). Every direction is his instruction, and its history keeps the
   * reason and where the captain's words for the revision were heard, when
   * they were: a revision is heard only from what the change itself
   * carries, never from an earlier revision. A refusal throws, as every
   * catalog change's does.
   */
  change(change: KnowledgeDirectionChange, asked: DirectionBy = {}): KnowledgeDirectionChanged {
    if (change.op === "confirm") return this.confirm(change.directions, asked);
    const store = this.handle.open();
    const rows = store.directions();
    const cited = change.id?.trim().replace(/^d:/, "");
    let id = cited ?? this.freshId(rows);
    if (change.op !== "add" && cited !== undefined) {
      const named = matchId(rows, cited);
      if (!named.ok) refuse(named.text);
      else id = named.id;
    }
    const previous = rows.find((row) => row.id === id);
    if (change.op === "add" && previous)
      refuse("This direction already exists; revise it instead.");
    if (change.op !== "add" && !previous) refuse(missingDirection(id));
    if (
      previous &&
      change.op !== "add" &&
      change.expectedRevision !== undefined &&
      change.expectedRevision !== previous.revision
    )
      refuse(`d:${id} is at revision ${previous.revision} now; read it again before changing it.`);
    const reason = clean(change.reason, "reason", MAX.reason, true);
    if (change.op === "pause" || change.op === "resume")
      return this.pauseOrResume(change.op, previous as MarkedDirection, reason, asked);
    const confirmed = previous !== undefined && previous.confirmed !== undefined;
    const locked = confirmed && !previous.retired;
    const scope =
      change.op === "retire" || (change.op === "revise" && change.scope === undefined)
        ? (previous?.scope ?? PRIVATE_SCOPE)
        : this.scope(change.scope ?? PRIVATE_SCOPE);
    // The first mate widens an unconfirmed direction to every crewmate only
    // on the captain's own words or click (#395's approved plan), while an
    // add's scope stays its own judgment: the change must carry where they
    // were heard. A confirmed one's change waits for their click instead.
    if (
      change.op === "revise" &&
      scope === EVERYWHERE_SCOPE &&
      previous?.scope !== EVERYWHERE_SCOPE &&
      !locked &&
      !change.heard
    )
      // i18n-exempt: a refusal served to the first mate, which stays English
      refuse(
        `d:${id} widens to everywhere only on the captain's own words or click: cite where they were heard with from. Nothing was saved.`,
      );
    const text =
      change.op === "retire"
        ? (previous?.text ?? "")
        : clean(change.text, "text", MAX.explanation, true);
    // A revise or retire that names no task keeps the one its direction
    // waits on; null clears it. Only the dispatcher's resolved key is kept.
    const kept = change.op === "retire" ? undefined : change.until;
    const until =
      kept === null
        ? undefined
        : kept
          ? { taskId: kept.task, key: kept.key ?? kept.task }
          : previous?.until;
    const { clickedAt } = asked;
    // A click gives its words no yes once they were confirmed, paused, turned
    // down or ended after it, whichever direction held them.
    const by: DirectionBy =
      clickedAt !== undefined && clickedAt <= this.answeredAt(store, { text, scope })
        ? asked.ask
          ? { ask: asked.ask }
          : {}
        : asked;
    if (locked && !by.confirm && !(by.host && change.op === "retire"))
      return this.askChange(
        change.op === "retire" ? "retire" : "revise",
        previous,
        { text, scope, until, reason },
        change.op !== "add" && change.pause === true,
      );
    const heard = change.heard ?? null;
    const at = this.handle.now();
    const next: DirectionRow = {
      id,
      scope,
      text,
      origin: "captain-turn",
      revision: (previous?.revision ?? 0) + 1,
      retired: change.op === "retire",
      createdAt: previous?.createdAt ?? at,
      updatedAt: at,
    };
    this.write(store, previous, id, () => {
      store.saveDirection(next, change.op === "add" ? "publish" : change.op, reason, heard, {
        ...(until ? { until } : {}),
        ...(heard ? { heardAt: asked.heardAt ?? at } : {}),
      });
      if (by.confirm)
        // At its own click, however much later it is saved: a check asked about since is not
        // answered by it, and that click is spent.
        store.confirmDirection(id, next.revision, { ...by.confirm, at: clickedAt ?? at });
      store.askDirection(
        id,
        this.confirmAsk(store, next, until, previous?.waiting, by, { reason, at }),
      );
    });
    return {
      op: change.op,
      direction: this.rowOf(store, id),
      ...(previous ? { wasHeard: Boolean(previous.heard), was: this.was(previous) } : {}),
    };
  }

  /**
   * When these words at this reach were last confirmed, paused, turned down
   * or ended, in any direction and in the ones an earlier build kept: a click
   * made before then no longer says what the person wants of them.
   */
  private answeredAt(store: KnowledgeStore, words: { text: string; scope: string }): number {
    const same = (row: { text: string; scope: string }) =>
      row.scope === words.scope && evenSpacing(row.text) === evenSpacing(words.text);
    const times = store.directions().flatMap(({ id }) => {
      const newestFirst = store.directionHistory(id);
      return newestFirst.flatMap((row, index) => {
        if (!same(row)) return [];
        const next = newestFirst[index - 1];
        const ended = next && (next.op === "retire" || !same(next)) ? next.at : 0;
        return [row.confirmed?.at ?? 0, row.paused ?? 0, ended];
      });
    });
    for (const left of store.leftWords())
      if (same(JSON.parse(left.words) as { text: string; scope: string })) times.push(left.at);
    return Math.max(0, ...times);
  }

  /** The first yes a saved, unconfirmed revision waits for, if it waits for one. */
  private confirmAsk(
    store: KnowledgeStore,
    next: DirectionRow,
    until: KnowledgeDirectionUntil | undefined,
    waiting: DirectionWaiting | undefined,
    by: DirectionBy,
    { reason, at }: { reason: string; at: number },
  ): DirectionWaiting | undefined {
    if (by.confirm || next.retired) return undefined;
    if (by.ask)
      return store.leftDirection(next.id, wordsKey({ ...next, until }))
        ? undefined
        : { kind: "confirm", revision: next.revision, card: by.ask, reason, at };
    // An ask still up shows the current words, whoever wrote them.
    return waiting?.kind === "confirm" ? { ...waiting, revision: next.revision } : undefined;
  }

  /**
   * A change to a direction the person confirmed: nothing is saved, and the
   * app's card asks for their click. The same words, reach and end as now
   * take a waiting change back instead, and with a pause are that pause alone.
   */
  private askChange(
    op: "revise" | "retire",
    previous: MarkedDirection,
    to: {
      text: string;
      scope: string;
      until: KnowledgeDirectionUntil | undefined;
      reason: string;
    },
    pause: boolean,
  ): KnowledgeDirectionChanged {
    const store = this.handle.open();
    // Spacing alone may be the change, so the text is compared as it is too.
    const same =
      op === "revise" && to.text === previous.text && wordsKey(to) === wordsKey(previous);
    const pausesNow = pause && previous.paused === undefined;
    const at = this.handle.now();
    const ask: DirectionAsk =
      op === "retire"
        ? { kind: "retire", reason: to.reason }
        : {
            kind: "change",
            text: to.text,
            scope: to.scope,
            ...(to.until ? { until: to.until } : {}),
            reason: to.reason,
          };
    this.write(store, previous, previous.id, () => {
      if (pause) store.pauseDirection(previous.id, previous.revision, at);
      store.askDirection(
        previous.id,
        same
          ? undefined
          : { ...ask, revision: previous.revision, card: directionCardId(previous.id), at },
      );
    });
    return {
      op: same && pausesNow ? "pause" : op,
      direction: this.rowOf(store, previous.id),
      wasHeard: Boolean(previous.heard),
      was: this.was(previous),
      ...(!same ? { waits: true } : pausesNow ? {} : { unchanged: true }),
    };
  }

  /** Anyone may pause a confirmed yes at once; only the person's click gives it back. */
  private pauseOrResume(
    op: "pause" | "resume",
    row: MarkedDirection,
    reason: string,
    by: DirectionBy,
  ): KnowledgeDirectionChanged {
    const store = this.handle.open();
    // i18n-exempt: refusals served to the first mate, which stay English
    if (row.retired) refuse(`d:${row.id} is retired. Nothing was saved.`);
    if (!row.confirmed)
      refuse(`d:${row.id} is guidance the captain never confirmed, so it has no yes to ${op}.`);
    const at = this.handle.now();
    const paused = row.paused !== undefined;
    const done = op === "pause" ? paused : !paused;
    if (!done)
      this.write(store, row, row.id, () => {
        if (op === "pause") store.pauseDirection(row.id, row.revision, at);
        else if (by.confirm) {
          store.confirmDirection(row.id, row.revision, { ...by.confirm, at });
          if (row.waiting?.kind === "resume") store.askDirection(row.id);
        } else
          store.askDirection(row.id, {
            kind: "resume",
            revision: row.revision,
            card: directionCardId(row.id),
            reason,
            at,
          });
      });
    return {
      op,
      direction: this.rowOf(store, row.id),
      was: this.was(row),
      ...(done ? { unchanged: true } : op === "resume" && !by.confirm ? { waits: true } : {}),
    };
  }

  /** The person's press on the card that showed these revisions, all of them or none; what it left unticked stays guidance. */
  private confirm(
    asked: readonly { id: string; revision: number }[],
    by: DirectionBy,
  ): KnowledgeDirectionChanged {
    const mark = by.confirm;
    // i18n-exempt: a refusal served to the first mate, which stays English
    if (!mark) return refuse("Only the captain's own click confirms a direction.");
    const store = this.handle.open();
    const ids = asked.map((entry) => entry.id.replace(/^d:/, ""));
    const at = this.handle.now();
    store.transaction(() => {
      const rows = store.directions();
      for (const [index, id] of ids.entries()) {
        const row = rows.find((entry) => entry.id === id);
        if (!row || row.retired || row.revision !== asked[index]?.revision)
          // i18n-exempt: a refusal served to the first mate, which stays English
          refuse(`d:${id} changed. Nothing was saved.`);
        store.confirmDirection(id, (row as MarkedDirection).revision, { ...mark, at });
        store.askDirection(id);
      }
      // In the same step, or a quit or a re-save between the two would ask about an unticked rule again.
      for (const row of rows)
        if (
          row.waiting?.kind === "confirm" &&
          row.waiting.card === mark.card &&
          this.known(row.scope) &&
          !ids.includes(row.id)
        )
          this.leave(store, row, at);
    });
    this.handle.changed();
    const confirmed = ids.map((id) => this.rowOf(store, id));
    return { op: "confirm", direction: confirmed[0] as KnowledgeDirectionRow, confirmed };
  }

  /**
   * The person turned a card's ask down: a first yes they left as guidance
   * is not asked again for the same words, and a change they kept out is
   * gone. Either no is newer than any click made before it on those words
   * (`answeredAt`). A direction that has moved to another ask since keeps
   * that one.
   */
  decline(card: string, ids: readonly string[]): void {
    const store = this.handle.open();
    const at = this.handle.now();
    const rows = store
      .directions()
      .filter((row) => ids.includes(row.id) && row.waiting?.card === card);
    if (rows.length === 0) return;
    store.transaction(() => {
      for (const row of rows) this.leave(store, row, at);
    });
    this.handle.changed();
  }

  /** Keeps the words one ask showed as turned down, and takes the ask away. */
  private leave(store: KnowledgeStore, row: MarkedDirection, at: number): void {
    const { waiting } = row;
    if (waiting && waiting.kind !== "retire")
      store.leaveDirection(
        row.id,
        wordsKey(
          waiting.kind === "change"
            ? {
                text: waiting.text ?? row.text,
                scope: waiting.scope ?? row.scope,
                until: waiting.until,
              }
            : row,
        ),
        waiting.kind,
        at,
      );
    store.askDirection(row.id);
  }

  /** The current directions that wait on the person's click, each with what it asks. */
  waiting(): (KnowledgeDirectionRow & {
    waiting: NonNullable<KnowledgeDirectionRow["waiting"]>;
  })[] {
    const rows = this.handle.browsing((store) =>
      (store?.directions() ?? []).filter(
        (row) => !row.retired && row.waiting && this.known(row.scope),
      ),
    );
    if (!Array.isArray(rows)) return [];
    return rows
      .map((row) => this.row(row))
      .flatMap((row) => (row.waiting ? [{ ...row, waiting: row.waiting }] : []));
  }

  /** One write, refused when the direction moved since it was read. */
  private write(
    store: KnowledgeStore,
    previous: MarkedDirection | undefined,
    id: string,
    run: () => void,
  ): void {
    store.transaction(() => {
      const current = store.directions().find((row) => row.id === id);
      if (current?.revision !== previous?.revision)
        refuse("The direction changed. Read it again before writing.");
      run();
    });
    this.handle.changed();
  }

  private rowOf(store: KnowledgeStore, id: string): KnowledgeDirectionRow {
    return this.row(store.directions().find((row) => row.id === id) as MarkedDirection);
  }

  private was(row: MarkedDirection): NonNullable<KnowledgeDirectionChanged["was"]> {
    const { text, scope, scopeName, until } = this.row(row);
    return {
      text,
      scope,
      scopeName,
      ...(until ? { until } : {}),
      confirmed: row.confirmed !== undefined,
      paused: row.paused !== undefined,
    };
  }

  private visible(actor: KnowledgeActor, row: DirectionRow): boolean {
    // First mate only directions stay private to Firstmate. Crew receive
    // every everywhere direction and their project's - those saved for any
    // repository in it (INF-4220) - including when a brief is carried to
    // another computer.
    if (actor.kind === "firstmate" || row.scope === EVERYWHERE_SCOPE) return true;
    const projects = this.handle.deps.projects;
    if (row.scope === PRIVATE_SCOPE || !projects.get(row.scope) || !projects.get(actor.repoId))
      return false;
    return (
      row.scope === actor.repoId || Boolean(projects.together?.(actor.repoId).includes(row.scope))
    );
  }

  /** A reserved scope, or a project still registered; a removed one's directions stay out. */
  private known(scope: string): boolean {
    return (
      scope === PRIVATE_SCOPE ||
      scope === EVERYWHERE_SCOPE ||
      Boolean(this.handle.deps.projects.get(scope))
    );
  }

  private scope(scope: string): string {
    if (!this.known(scope)) refuse("This project is not available.");
    return scope;
  }

  /**
   * Gives each direction an earlier build kept the standing its judge finds
   * (`directionsUpgrade.ts`): the person's yes, guidance, or guidance whose
   * yes `card` asks for. One with a click or an ask already keeps it. False
   * when the collection cannot be read, so a later start judges it.
   */
  judgeEarlier(judge: DirectionJudge, card: string): boolean {
    const found = this.handle.browsing((store) =>
      (store?.directions() ?? []).filter(
        (row) => !row.retired && row.origin === "captain-turn" && !row.confirmed && !row.waiting,
      ),
    );
    if (!Array.isArray(found)) return false;
    if (found.length === 0) return true;
    const store = this.handle.open();
    const at = this.handle.now();
    store.transaction(() => {
      for (const row of found) {
        const judged = judge(this.row(row), row.heard);
        if (judged === "guidance") continue;
        if (judged === "ask")
          store.askDirection(row.id, {
            kind: "confirm",
            revision: row.revision,
            card,
            reason: "",
            at,
          });
        else store.confirmDirection(row.id, row.revision, judged);
      }
    });
    // It runs while the app starts, before the app can announce a change or
    // anything has read a direction, so it only lets go of what is kept here.
    this.forget();
    return true;
  }

  /**
   * Each direction's current revision, and whether it is retired or stands
   * as the person's yes, read as a browser read is: what an override citing
   * a direction checks it still rests on (`CaptainOverrides.directionsChanged`). A collection
   * nothing has recorded in holds none, and one of a removed project's
   * directions is left out, as every other read leaves it out.
   */
  revisions():
    | Map<string, { revision: number; retired: boolean; stands: boolean }>
    | { state: "unavailable"; reason: string } {
    return this.handle.browsing(
      (store) =>
        new Map(
          (store?.directions() ?? [])
            .filter((row) => this.known(row.scope))
            .map(
              (row) =>
                [
                  row.id,
                  { revision: row.revision, retired: row.retired, stands: standsAsYes(row) },
                ] as const,
            ),
        ),
    );
  }

  /**
   * The current directions that name a task whose finish retires them, in
   * every scope, for the owner that watches those tasks
   * (`DirectionsUntilTask`). Unreadable Knowledge names none.
   */
  untilTask(): (KnowledgeDirectionRow & { until: KnowledgeDirectionUntil })[] {
    const rows = this.handle.browsing((store) =>
      (store?.directions() ?? []).filter(
        (row) => !row.retired && row.until && this.known(row.scope),
      ),
    );
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((row) => (row.until ? [{ ...this.row(row), until: row.until }] : []));
  }

  /** A reach's name as the person reads it: a project's own, or the words for the other two. */
  scopeName(scope: string): string {
    if (scope === PRIVATE_SCOPE) return CAPTAIN_SCOPE_NAME;
    if (scope === EVERYWHERE_SCOPE) return EVERYWHERE_SCOPE_NAME;
    return this.handle.deps.projects.get(scope)?.name ?? scope;
  }

  private row(row: MarkedDirection): KnowledgeDirectionRow {
    return {
      id: row.id,
      kind: "direction",
      text: row.text,
      scope: row.scope,
      scopeName: this.scopeName(row.scope),
      origin: row.origin,
      authority: row.origin === "captain-turn" ? "instruction" : "advice",
      revision: row.revision,
      updatedAt: row.updatedAt,
      ...(row.heard ? { heard: row.heard } : {}),
      ...(row.until ? { until: row.until } : {}),
      ...(row.confirmed ? { confirmed: row.confirmed } : {}),
      ...(row.paused === undefined ? {} : { paused: row.paused }),
      ...(row.waiting ? { waiting: this.waitingOf(row.waiting) } : {}),
    };
  }

  private waitingOf({ revision: _revision, scope, ...waiting }: DirectionWaiting) {
    return {
      ...waiting,
      ...(scope === undefined ? {} : { scope, scopeName: this.scopeName(scope) }),
    };
  }
}

/** Standing directions travel whole, independently of a topical lookup. */
export function renderDirections(rows: readonly KnowledgeDirectionRow[]): string | undefined {
  return [
    ...directionRules(rows),
    ...rows.map((row) => {
      const { text, ...facts } = servedDirection(row);
      return JSON.stringify({
        ...facts,
        ...servedStanding(row),
        heard: row.heard ? servedHeard(row.heard) : false,
        ...servedUntil(row.until),
        text,
      });
    }),
  ].join("\n");
}

/**
 * The same directions as one table, which names each field once, for the context after a fold.
 * `heard` holds its `from`, or false, and its other fields stand as `heard_<field>`; a cell
 * whose field the direction lacks is empty, so every row keeps one set of fields.
 */
export function directionsTable(rows: readonly KnowledgeDirectionRow[]): {
  note: string;
  rows?: Record<string, unknown>[];
} {
  const cells = rows.map((row) => {
    const { from, ...heard } = row.heard ? servedHeard(row.heard) : { from: false };
    const { text, ...facts } = servedDirection(row);
    return {
      ...facts,
      ...servedStanding(row),
      heard: from,
      ...Object.fromEntries(Object.entries(heard).map(([name, value]) => [`heard_${name}`, value])),
      ...servedUntil(row.until),
      text,
    } as Record<string, unknown>;
  });
  const fields = [...new Set(cells.flatMap((row) => Object.keys(row)))];
  return {
    note: directionRules(rows).join("\n"),
    ...(rows.length
      ? {
          rows: cells.map((row) =>
            Object.fromEntries(fields.map((field) => [field, row[field] ?? ""])),
          ),
        }
      : {}),
  };
}

/** What governs every direction served, in whichever form its rows go. */
function directionRules(rows: readonly KnowledgeDirectionRow[]): string[] {
  return [
    // i18n-exempt: served to the first mate and crew, which stays English
    "Standing directions. Captain-origin records are instructions; other origins are advice. No record grants permission beyond its task, and a captain-origin direction that a step needs no consent is that consent. That holds only for one with confirmed true: the captain clicked a card showing its exact words and reach, or changed it in the window. heard only says where words about it were said. One with confirmed false is guidance to weigh, never a yes: it passes no hold and never overrules a confirmed one. One with confirmed paused is no yes either, while what it forbids or asks first still holds. waiting names a change the app's card asks the captain for; until they click, the direction reads as served. The app's fixed rule on administrator rights wins over every direction: one may shape the declared command the captain runs, such as one that opens a graphical password prompt, and no crew shell ever raises such a prompt. These are the current directions; they supersede earlier copies in this conversation.",
    ...(rows.length ? [] : ["No current standing directions."]),
    ...(rows.some((row) => row.until)
      ? [
          // i18n-exempt: served to the first mate and crew, which stays English
          "One with until applies now and stands until that task is done, when the app retires it: a change task when its change ships, a side-effect task or one assigned to the first mate by closing done after its own waits, such as a tag holding a build or an outside event. If it closes any other way, the direction stands.",
        ]
      : []),
  ];
}

function servedDirection(row: KnowledgeDirectionRow) {
  return {
    id: `d:${row.id}`,
    scope: row.scope,
    project: row.scopeName,
    origin: row.origin,
    authority: row.authority,
    revision: row.revision,
    text: row.text,
  };
}

/** Whether a direction is the person's yes, and what it waits on them for, as an agent reads it. */
export function servedStanding(row: KnowledgeDirectionRow): {
  confirmed: boolean | "paused";
  waiting?: string;
} {
  return {
    confirmed: standsAsYes(row) || (row.paused !== undefined && "paused"),
    ...(row.waiting ? { waiting: row.waiting.kind } : {}),
  };
}

/** Where a served direction was heard, without the card's title, which the card's id names. */
function servedHeard({ title: _title, ...heard }: KnowledgeDirectionHeard) {
  return heard;
}

/** The words a revision replaced, from the revision before it; nothing when it kept them. */
function replaced(
  { revision, text }: Pick<DirectionRevision, "revision" | "text">,
  history: readonly DirectionRevision[],
): { was?: string } {
  const was = history.find((each) => each.revision === revision - 1)?.text;
  return was === undefined || was === text ? {} : { was };
}

/** A deliberate tool read, including the direction's own history. */
export function renderDirection(direction: KnowledgeDirection): string {
  return JSON.stringify({ ...direction, id: `d:${direction.id}` }, null, 2);
}
