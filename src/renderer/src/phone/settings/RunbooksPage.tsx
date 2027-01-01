import { Button, Switch } from "../../design";
import type { PhoneRunbooks } from "../../settings/phonePages";
import { Note, Problem } from "./parts";
import type { PhoneChanges, PhonePages } from "./usePhonePages";

/** Each runbook with its switch, built-in ones first, then the person's own, then each project's. */
export function RunbooksPage({
  page,
  changes,
  presses,
}: {
  page: PhoneRunbooks;
  changes: PhoneChanges;
  presses: Pick<PhonePages["presses"], "setRunbook" | "applyRunbook">;
}) {
  return (
    <>
      <Note>{page.lead}</Note>
      {page.groups.map((group) => (
        <section key={group.id} className="phone-group">
          <h2 className="phone-label">{group.label}</h2>
          {group.empty && <Note>{group.empty}</Note>}
          {group.books.length > 0 && (
            <ul className="phone-list">
              {group.books.map((book) => {
                const apply = book.apply;
                const words = changes.words(book.id);
                return (
                  <li key={book.id} className="phone-row" data-phone-runbook={book.id}>
                    <span className="phone-row-words">
                      <span>{book.name}</span>
                      {book.error ? (
                        <small data-tone="warn">{book.error}</small>
                      ) : (
                        <small>{book.description}</small>
                      )}
                      {book.from && <small>{book.from}</small>}
                      {book.notes?.map((note) => (
                        <small key={note} className="phone-kept-lines">
                          {note}
                        </small>
                      ))}
                      {apply && (
                        <Button
                          variant="secondary"
                          disabled={changes.off}
                          pending={changes.working(book.id)}
                          onClick={() => void presses.applyRunbook(book.id, apply.commit)}
                        >
                          {apply.label}
                        </Button>
                      )}
                      {words && <Problem words={words} />}
                    </span>
                    {!book.error && (
                      <Switch
                        checked={book.enabled}
                        aria-label={book.name}
                        disabled={changes.off}
                        onChange={(on) => void presses.setRunbook(book.id, on)}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
      <Note>{page.foot}</Note>
    </>
  );
}
