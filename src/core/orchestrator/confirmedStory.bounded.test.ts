import { type ChangePresentationRecord, readyPresentation } from "@shared/changePresentation";
import { expect, it } from "vitest";
import { arrange, BRANCH, HEAD, TASK } from "../../../tests/helpers/changePresentationsHarness";
import { stageChangePresentation } from "../pi/changePresentation";

/**
 * The rule (held batch #3950, where a merge card call that stopped for missing proof cancelled the
 * early run the batch owed): a confirmed story keeps counting for its batch until a newer one is
 * confirmed or describes another version, and no unconfirmed story, nor one of another version,
 * ever passes for it. The merge card takes the newest story alone, once it is confirmed.
 *
 * A bounded check: every order of up to five of these events on the real story ledger, from one
 * story prepared: a story prepared for either of two versions, the newest one confirmed on its
 * pushed branch, and that confirmation taken back because the batch's write was dropped unrun. The
 * expected answers come from a list of what was prepared and confirmed, never from the ledger.
 */
const OTHER = "b7e2d4f6a8c0913253647586970a1b2c3d4e5f60";
const EVENTS = ["prepare", "prepare for the other version", "confirm", "dropped"] as const;
const MOST = 5;

type Told = { head: string; subject: string; revision: number };
type State = { newest: Told; confirmed?: Told | undefined };

it("counts the story last confirmed, and only it, in every order of stories prepared, confirmed and dropped", async () => {
  const at = await arrange();
  const { views: _views, ...draft } = at.draft;
  const ledger = () =>
    at.tasks.delivery.changePresentation(TASK, BRANCH) as ChangePresentationRecord;

  const prepare = async (head: string, revision: number): Promise<Told> => {
    const subject = `fix(parser): say it the ${revision}. way`;
    at.setHead(head);
    const staged = await stageChangePresentation(
      { ...draft, head, noPicture: "No screen shows it.", squash: { subject, body: "Said." } },
      { taskId: TASK, worktree: at.worktree, dir: at.media },
    );
    expect(await at.service.prepare(TASK, staged, at.forge)).toBe(revision);
    return { head, subject, revision };
  };
  const confirm = ({ head, revision }: Told) => {
    at.setHead(head);
    return at.service.confirmBranch(TASK, revision, at.forge, BRANCH, draft.title);
  };
  const act = async (event: (typeof EVENTS)[number], state: State): Promise<State> => {
    const { newest, confirmed } = state;
    if (event === "confirm") {
      await confirm(newest);
      return { newest, confirmed: newest };
    }
    if (event === "dropped") {
      const before = ledger();
      await confirm(newest);
      await at.service.unconfirmBranch(TASK, BRANCH, before);
      return state;
    }
    const head = event === "prepare" ? HEAD : OTHER;
    return { newest: await prepare(head, newest.revision + 1), confirmed };
  };

  let states = 0;
  const check = ({ newest, confirmed }: State, order: readonly string[]) => {
    states += 1;
    const counts = confirmed?.head === newest.head;
    const as = ({ head, subject }: Told) => ({ head, squashSubject: subject });
    const read = {
      counts: at.service.confirmedOnBranch(TASK, BRANCH),
      aside: at.service.setAsideOnBranch(TASK, BRANCH),
      subjects: [HEAD, OTHER].map((head) => at.service.batchSubject(TASK, BRANCH, head)),
      card: readyPresentation(ledger())?.revision,
    };
    expect(read, order.join(", ")).toEqual({
      counts: confirmed && counts ? expect.objectContaining(as(confirmed)) : undefined,
      aside:
        confirmed && !counts
          ? {
              change: expect.objectContaining(as(confirmed)),
              newer: expect.objectContaining({ revision: newest.revision, head: newest.head }),
            }
          : undefined,
      subjects: [HEAD, OTHER].map((head) =>
        confirmed?.head === head ? confirmed.subject : undefined,
      ),
      card: confirmed === newest ? newest.revision : undefined,
    });
  };

  const walk = async (state: State, order: readonly string[]): Promise<void> => {
    check(state, order);
    if (order.length === MOST) return;
    const kept = structuredClone(ledger());
    for (const event of EVENTS) {
      at.tasks.delivery.updateChangePresentation(TASK, () => structuredClone(kept), BRANCH);
      await walk(await act(event, state), [...order, event]);
    }
  };
  await walk({ newest: await prepare(HEAD, 1) }, []);
  // 4^0 to 4^5 orders.
  expect(states).toBe(1365);
});
