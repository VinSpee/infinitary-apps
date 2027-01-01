import type { PanelKnowledgeDirection, PanelKnowledgeDirectionRead } from "@infinitary/contracts";
import { Button, focusWithRing } from "@infinitary/ui";
import { AskButton, Block, Words } from "./inspector";
import { Pager } from "./lists";
import * as m from "./messages.generated";
import type { Section } from "./place";
import {
  directionConfirmed,
  directionHeard,
  directionOrigin,
  directionScopeName,
  directionWaiting,
  heardOnConfirmingCard,
  OP_WORDS,
  whenOf,
} from "./words";

/** A direction's words before and after a change, each under its own name. */
function OldAndNew({ from, to }: { from: string; to: string }) {
  return (
    <>
      <p className="fm-kb-note">{m.knowledgePanelOldWords()}</p>
      <p data-knowledge-direction-words="old">
        <Words text={from} />
      </p>
      <p className="fm-kb-note">{m.knowledgePanelNewWords()}</p>
      <p data-knowledge-direction-words="new">
        <Words text={to} />
      </p>
    </>
  );
}

/** What a card asks about the direction, and the words and reach a yes would save. */
function Waiting({ note }: { note: PanelKnowledgeDirection }) {
  const { waiting } = note;
  if (!waiting) return null;
  const { text, scope, scopeName = "" } = waiting;
  return (
    <Block title={m.knowledgePanelWaitingTitle()}>
      <p data-knowledge-direction-waiting={waiting.kind}>{directionWaiting(waiting)}</p>
      {text !== undefined && text !== note.text ? <OldAndNew from={note.text} to={text} /> : null}
      {scope !== undefined && scope !== note.scope ? (
        <p>{m.knowledgePanelWaitingReach({ reach: directionScopeName({ scope, scopeName }) })}</p>
      ) : null}
    </Block>
  );
}

export function DirectionInspector({
  read,
  section,
  onSection,
  onPage,
  onBack,
  onAsk,
}: {
  read: PanelKnowledgeDirectionRead | null;
  section: Section;
  onSection: (section: Section) => void;
  onPage: (page: number) => void;
  onBack: (() => void) | null;
  onAsk: (() => void) | null;
}) {
  const tab = section === "history" ? "history" : "overview";
  const back = onBack ? (
    <div className="fm-kb-back">
      <Button variant="secondary" size="sm" data-knowledge-back="" onClick={onBack}>
        {m.knowledgePanelBack()}
      </Button>
    </div>
  ) : null;
  if (read?.state !== "ready")
    return (
      <div className="fm-kb-inspector-inner">
        {back}
        <p className="fm-kb-quiet">
          {!read
            ? m.knowledgePanelReading()
            : read.state === "unavailable"
              ? read.reason
              : m.knowledgePanelRecordUnavailable()}
        </p>
      </div>
    );
  const note = read.direction;
  return (
    <div
      className="fm-kb-inspector-inner"
      data-knowledge-inspector={note.id}
      data-knowledge-direction=""
    >
      {back}
      <div className="fm-kb-eyebrow">
        {m.knowledgePanelDirectionEyebrow({ revision: String(note.revision) })}
      </div>
      <h3 className="fm-kb-heading" data-knowledge-heading="">
        <Words text={note.text} />
      </h3>
      <span className="fm-kb-chip">
        {note.retired
          ? m.knowledgePanelRetired()
          : note.authority === "instruction"
            ? m.knowledgePanelInstruction()
            : m.knowledgePanelAdvice()}
      </span>
      <div
        className="fm-kb-sections"
        role="tablist"
        aria-label={m.knowledgePanelInspectorSections()}
      >
        {(["overview", "history"] as const).map((name) => (
          <button
            type="button"
            key={name}
            role="tab"
            aria-selected={tab === name}
            tabIndex={tab === name ? 0 : -1}
            data-knowledge-section={name}
            onClick={() => onSection(name)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const next = tab === "overview" ? "history" : "overview";
              onSection(next);
              const button = event.currentTarget.parentElement?.querySelector<HTMLElement>(
                `[data-knowledge-section="${next}"]`,
              );
              if (button) focusWithRing(button);
            }}
          >
            {name === "overview"
              ? m.knowledgePanelSectionOverview()
              : m.knowledgePanelSectionHistory()}
          </button>
        ))}
      </div>
      <div className="fm-kb-section" role="tabpanel" data-knowledge-section-body={tab}>
        {tab === "overview" ? (
          <>
            <Waiting note={note} />
            <Block title={m.knowledgePanelConfirmTitle()}>
              <p
                data-knowledge-direction-confirmed={
                  note.paused === undefined ? (note.confirmed?.from ?? "none") : "paused"
                }
              >
                {note.paused === undefined
                  ? directionConfirmed(note.confirmed)
                  : m.knowledgePanelPaused({ when: whenOf(note.paused) })}
              </p>
            </Block>
            <Block title={m.knowledgePanelAppliesTo()}>
              <p>{directionScopeName(note)}</p>
              <p className="fm-kb-id">{note.scope}</p>
            </Block>
            <Block title={m.knowledgePanelRecordedOrigin()}>
              <p>{directionOrigin(note.origin)}</p>
              <p className="fm-kb-id">{note.origin}</p>
            </Block>
            {note.paused === undefined && heardOnConfirmingCard(note) ? null : (
              <Block title={m.knowledgePanelHeardTitle()}>
                <p data-knowledge-direction-heard={note.heard?.from ?? "none"}>
                  {directionHeard(note.heard)}
                </p>
              </Block>
            )}
            <p className="fm-kb-note">{m.knowledgePanelDirectionNote()}</p>
            <p className="fm-kb-count">
              {m.knowledgePanelDirectionDates({
                created: whenOf(note.createdAt),
                updated: whenOf(note.updatedAt),
              })}
            </p>
            <p className="fm-kb-id">{`d:${note.id}`}</p>
          </>
        ) : (
          <>
            <p className="fm-kb-note">{m.knowledgePanelDirectionHistoryNote()}</p>
            <Pager
              page={note.page}
              shown={note.history.length}
              total={note.total}
              onPage={onPage}
              where="head"
            />
            {note.history.map((revision) => (
              <div
                className="fm-kb-source"
                key={revision.revision}
                data-knowledge-direction-revision={revision.revision}
              >
                <div className="fm-kb-check-head">
                  {m.knowledgePanelDirectionRevisionHead({
                    revision: String(revision.revision),
                    op: OP_WORDS[revision.op],
                    when: whenOf(revision.at),
                  })}
                </div>
                <p>{directionOrigin(revision.origin)}</p>
                {revision.op === "retire" ? null : (
                  <p data-knowledge-direction-confirmed={revision.confirmed?.from ?? "none"}>
                    {directionConfirmed(revision.confirmed)}
                  </p>
                )}
                {revision.op !== "retire" && heardOnConfirmingCard(revision) ? null : (
                  <p data-knowledge-direction-heard={revision.heard?.from ?? "none"}>
                    {directionHeard(revision.heard)}
                  </p>
                )}
                {revision.was === undefined ? (
                  <p>
                    <Words text={revision.text ?? m.knowledgePanelDirectionRetiredRevision()} />
                  </p>
                ) : (
                  <OldAndNew from={revision.was} to={revision.text} />
                )}
                <p className="fm-kb-note">
                  <Words text={revision.evidence} />
                </p>
              </div>
            ))}
            <Pager
              page={note.page}
              shown={note.history.length}
              total={note.total}
              onPage={onPage}
              where="foot"
            />
          </>
        )}
      </div>
      <AskButton onAsk={onAsk} />
    </div>
  );
}
