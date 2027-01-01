import * as m from "@shared/i18n/messages.generated";
import type { TaskDetail } from "@shared/tasks";
import { useState } from "react";
import { useProjectTags } from "../app/useProjectTags";
import { useTaskChange } from "../app/useTaskChange";
import { RowMenu } from "../design";

/**
 * The record's Tags row on its Info tab (docs/task-tags.md): the tags the
 * task carries, then Edit tags, a menu of the project's tags each ticked on
 * or off. A tick saves at once and leaves the menu open. Drawn only once the
 * project has tags or the task carries one, or while it says why a tick was
 * not made: the tag may be gone from the project by then.
 */
export function RecordTags({ detail }: { detail: TaskDetail }) {
  const projectTags = useProjectTags(detail.projectId);
  const carried = detail.tags ?? [];
  const [refusal, setRefusal] = useState<string | null>(null);
  const change = useTaskChange();
  if (projectTags.length === 0 && carried.length === 0 && refusal === null) return null;
  const on = new Set(carried.map((tag) => tag.id));
  const flip = (tagId: string) => {
    const next = new Set(on);
    if (next.has(tagId)) next.delete(tagId);
    else next.add(tagId);
    setRefusal(null);
    change(detail.id, () => window.infinitary.task.tags(detail.id, [...next])).then(
      (result) => {
        if (!result.ok) setRefusal(result.text);
      },
      (caught: unknown) =>
        setRefusal(caught instanceof Error ? caught.message : m.recordTagsFailed()),
    );
  };
  return (
    <div className="row" data-record-tags-row="">
      <div className="label" data-task-fact-label="">
        {m.recordFactTags()}
      </div>
      <div
        className="title"
        data-task-fact="tags"
        style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", flexWrap: "wrap" }}
      >
        <span style={carried.length === 0 ? { color: "var(--fg-3)" } : undefined}>
          {carried.length === 0 ? m.recordTagsNone() : carried.map((tag) => tag.name).join(", ")}
        </span>
        {projectTags.length > 0 && (
          <span data-record-tags="">
            <RowMenu
              label={m.recordTagsEdit()}
              word={m.recordTagsEdit()}
              items={projectTags.map((tag) => ({
                id: tag.id,
                label: tag.name,
                detail: tag.description,
                checked: on.has(tag.id),
                onSelect: () => flip(tag.id),
              }))}
            />
          </span>
        )}
        {refusal && (
          <span role="alert" style={{ color: "var(--danger)", fontSize: "var(--text-xs)" }}>
            {refusal}
          </span>
        )}
      </div>
    </div>
  );
}
