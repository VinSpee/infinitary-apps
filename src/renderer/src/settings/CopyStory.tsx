import * as m from "@shared/i18n/messages.generated";
import type { CopyChange, CopySide, LinkedItem, SharedCopy } from "@shared/sharedCopies";
import { useId, useState } from "react";
import { useShellStore } from "../app/store";
import { Button } from "../design/core/Button";
import { openTask } from "../plugins/point/openTask";
import { openPage } from "./AddressLink";
import { Chevron } from "./Chevron";
import {
  copyDay,
  copyFilesWords,
  copyRefusal,
  copySides,
  lastReadWords,
  readWords,
} from "./copyWords";
import { SETTINGS_QUIET_TEXT } from "./settingRows";
import "./communityLists.css";

/**
 * Which of the person's own item and its shared copy changed since the last
 * share (docs/listing-share.md, "Linked copies"), in Community's Mine and on
 * the item's page: one line, and what changed, in the words of the tasks and
 * commits that did it. It never draws what is in a file.
 */

export function CopyStory({
  item: { kind, id, name },
  copy,
  off,
  kept,
}: {
  item: LinkedItem;
  copy: SharedCopy;
  /** Why nothing can change now, for a home out of reach. */
  off: string | undefined;
  /** Reads the items again once a change is kept; the pressed button goes with it, so its place takes the focus. */
  kept: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const told = useId();
  const { yours, theirs, proposed } = copy;
  // A change that comes after this one was settled starts closed: its line was never opened.
  if (open && !yours && !theirs) setOpen(false);
  const stale = readWords(copy);
  const lastRead = lastReadWords(copy, Date.now());
  const keep = async () => {
    if (!yours) return;
    setSaving(true);
    const answer = await window.infinitary.listings
      .link({ act: "keep", item: { kind, id }, seen: yours.seen })
      .catch(() => null);
    setSaving(false);
    setError(copyRefusal(answer) ?? null);
    await kept();
  };
  return (
    <div className="fm-copy" data-copy={copy.stands}>
      {stale !== null && (
        <p
          data-copy-read={copy.failed ?? (copy.readAt === undefined ? "reading" : "own")}
          role="status"
        >
          <span>{stale}</span>
          {lastRead !== undefined && <span>{lastRead}</span>}
        </p>
      )}
      {(yours || theirs) && (
        <div className="fm-copy-acts">
          <button
            type="button"
            className="fm-copy-open"
            aria-expanded={open}
            aria-controls={open ? told : undefined}
            aria-label={m.communityCopyWhatNamed({ name })}
            onClick={() => setOpen(!open)}
          >
            <Chevron />
            {m.communityCopyWhat()}
          </button>
          {copy.stands === "yours" && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={m.communityCopyKeepNamed({ name })}
              pending={saving}
              disabled={saving}
              off={off !== undefined}
              note={off}
              onClick={() => void keep()}
            >
              {m.communityCopyKeep()}
            </Button>
          )}
        </div>
      )}
      {error !== null && (
        <p role="alert" data-copy-error="">
          {error}
        </p>
      )}
      {open && (yours || theirs) && (
        <div id={told} className="fm-copy-told">
          {copySides(copy).map(({ id: mark, ...one }) => (
            <Side key={mark} mark={mark} {...one} />
          ))}
        </div>
      )}
      {proposed && (
        <p data-copy-proposed="">
          <button type="button" className="fm-shared-link" onClick={() => openPage(proposed.url)}>
            {m.communityCopyProposed({ count: proposed.count })}
          </button>
        </p>
      )}
    </div>
  );
}

/** One copy's changes, in words, then the files they touched. A title names the copy when both changed. */
function Side({ mark, title, side }: { mark: "yours" | "theirs"; title?: string; side: CopySide }) {
  const { changes, moreChanges } = side;
  return (
    <section aria-label={title} data-copy-side={mark}>
      {title !== undefined && <h3>{title}</h3>}
      {changes.length === 0 ? (
        <p data-copy-no-words="">{m.communityCopyNoWords()}</p>
      ) : (
        <ul>
          {changes.map((change) => (
            <Told key={`${change.at} ${change.url ?? change.words}`} change={change} />
          ))}
        </ul>
      )}
      {moreChanges > 0 && <p>{m.communityCopyMoreChanges({ count: moreChanges })}</p>}
      <p data-copy-files="" style={{ color: SETTINGS_QUIET_TEXT }}>
        {copyFilesWords(side)}
      </p>
    </section>
  );
}

function Told({ change }: { change: CopyChange }) {
  const { words, at, by, url, task } = change;
  const show = (taskId: string) => {
    const shell = useShellStore.getState();
    if (shell.view !== "home") shell.setView("home");
    void openTask({ taskId }).catch(() => {});
  };
  return (
    <li>
      <bdi>{words}</bdi>
      <span className="fm-copy-by">
        <time dateTime={new Date(at).toISOString()}>{copyDay(change)}</time>
        {by !== undefined && <span>{m.communityByAuthor({ author: by })}</span>}
        {url !== undefined && (
          <button
            type="button"
            className="fm-shared-link"
            aria-label={m.communityCopyOnGitHubNamed({ words })}
            onClick={() => openPage(url)}
          >
            {m.communityCopyOnGitHub()}
          </button>
        )}
        {task && (
          <button
            type="button"
            className="fm-shared-link"
            aria-label={`${task.key} ${task.title}`}
            onClick={() => show(task.id)}
          >
            {task.key}
          </button>
        )}
      </span>
    </li>
  );
}
