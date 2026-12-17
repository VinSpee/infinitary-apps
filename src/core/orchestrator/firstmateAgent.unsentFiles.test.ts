import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { fakeClockEachTest, setup, tick, toolsOf } from "../../../tests/helpers/firstmateHarness";
import { prepareComposerTurn } from "../composerTurn";
import { crewmateTempDir } from "../paths";
import { HANDOVER_IN_DIR_NAME } from "../tasks/handoverFiles";

fakeClockEachTest();

/**
 * Intent: spawn_crewmate and create_task start or file work whose words
 * name an attached file only when its brief carries an intact copy, or
 * nothing is filed or started and the first mate is told how to carry it.
 * Five planning starts in a row once began from words naming a book the
 * captain had sent in an earlier message, each told of a file its brief
 * never delivered. Driven through the real agent, crew and task record over
 * scripted sessions, with a real kept copy.
 */
describe("work whose words name an attached file starts only carrying it", () => {
  type Fixture = ReturnType<typeof setup>;
  const book = Buffer.concat([
    Buffer.from("PK\u0003\u0004mimetypeapplication/epub+zip"),
    Buffer.alloc(130 * 1024, 7),
  ]);
  const finish = async (f: Fixture) => {
    f.session.emitTurnEnd("On it.");
    f.session.resolveNextPrompt();
    await tick();
  };
  const run = async (f: Fixture, name: string, params: Record<string, unknown>) =>
    (await toolsOf(f.specs).get(name)?.execute(name, params))?.content[0]?.text ?? "";
  /** The captain's message carrying the book, and its line as the first mate was served it. */
  const sendBook = async (f: Fixture) => {
    const turn = prepareComposerTurn({
      text: "here is the guide",
      attachedFiles: [{ name: "field-guide.epub", data: book.toString("base64") }],
    });
    await f.agent.converse(turn);
    const line = turn.text.split("\n").find((text) => text.startsWith("[attached file: "));
    const ask = f.tasks.capture.listAsks().at(-1);
    if (!line || !ask) throw new Error("the message kept no file");
    return { line, ask, file: turn.messageFiles[0] };
  };
  const words = (line: string) => `turn this guide into a web app\n\n${line}`;
  const spawn = (f: Fixture, line: string, extra: Record<string, unknown> = {}) =>
    run(f, "spawn_crewmate", {
      title: "Plan the guide web app",
      goal: "Plan a web app built from the guide.",
      user_words: words(line),
      ...extra,
    });
  /** What the task's crewmate was first handed, once its start has run. */
  const briefOf = async (f: Fixture, taskId: string) => {
    let brief = "";
    await vi.waitFor(() => {
      const session = f.crewSessions[f.crewSpecs.findIndex((spec) => spec.owner === taskId)];
      brief = session?.prompts[0]?.text ?? "";
      expect(brief).not.toBe("");
    });
    return brief;
  };
  const deliveredBook = (f: Fixture, taskId: string, brief: string) => {
    const handover = `${crewmateTempDir(f.paths, taskId)}/${HANDOVER_IN_DIR_NAME}/`;
    const path = brief.match(/Attached file field-guide\.epub \(130 KB\): (\/\S+)/)?.[1] ?? "";
    expect(path.startsWith(handover)).toBe(true);
    expect(readFileSync(path).equals(book)).toBe(true);
  };

  it("starts work from the very message carrying the file and delivers it", async () => {
    const f = setup({ silent: true });
    const { line } = await sendBook(f);

    const started = await spawn(f, line);
    const taskId = started.match(/Recorded task (\w{8})/)?.[1] ?? "";
    expect(taskId).not.toBe("");
    deliveredBook(f, taskId, await briefOf(f, taskId));
    await finish(f);
  });

  it("refuses a start from a later message until its basis names the task keeping the file", async () => {
    const f = setup({ silent: true });
    const { line, ask } = await sendBook(f);
    // The first mate answers the book's message on its own: a note files it under a task.
    await run(f, "emit_card", { title: "Guide received", body: "<p>I have the guide.</p>" });
    await finish(f);
    const keeper = f.tasks.get(f.tasks.capture.getAsk(ask.id)?.taskId ?? "");
    const keeperRef = keeper?.key || keeper?.id || "";
    expect(keeperRef).not.toBe("");
    await f.agent.converse("turn this guide into a web app");
    const before = f.tasks.list().length;

    await expect(spawn(f, line)).rejects.toThrow(
      `Nothing was spawned. Its words name an attached file its crewmate would start without: no message this call names, and no task its brief carries forward, holds an intact copy. The captain's message ${ask.id} keeps ${line}: name it in ask_id, or ${keeperRef}, the task it is attached to, as shape.basis.`,
    );
    expect(f.tasks.list()).toHaveLength(before);
    const filed = await run(f, "create_task", {
      title: "Plan the guide web app",
      goal: "Plan a web app built from the guide.",
      user_words: words(line),
    });
    expect(filed).toBe(
      `Nothing was filed. Its words name an attached file its crewmate would start without: no message this call names, and no task its brief carries forward, holds an intact copy. The captain's message ${ask.id} keeps ${line}: name it in ask_id, or ${keeperRef}, the task it is attached to, as basis.`,
    );
    expect(f.tasks.list()).toHaveLength(before);

    const started = await spawn(f, line, { shape: { basis: keeperRef } });
    const taskId = started.match(/Recorded task (\w{8})/)?.[1] ?? "";
    expect(taskId).not.toBe("");
    deliveredBook(f, taskId, await briefOf(f, taskId));
    await finish(f);
  });

  it("refuses a start naming only the words' message while the turn holds the one keeping the file", async () => {
    const f = setup({ silent: true });
    const { line, ask: bookAsk } = await sendBook(f);
    await f.agent.converse("turn this guide into a web app");
    const wordsAsk = f.tasks.capture.listAsks().at(-1);

    await expect(spawn(f, line, { ask_id: [wordsAsk?.id] })).rejects.toThrow(
      `Nothing was spawned. Its words name an attached file its crewmate would start without: no message this call names, and no task its brief carries forward, holds an intact copy. The captain's message ${bookAsk.id} keeps ${line}: name it in ask_id.`,
    );

    const started = await spawn(f, line, { ask_id: [wordsAsk?.id, bookAsk.id] });
    const taskId = started.match(/Recorded task (\w{8})/)?.[1] ?? "";
    expect(taskId).not.toBe("");
    deliveredBook(f, taskId, await briefOf(f, taskId));
    await finish(f);
  });

  it("checks the words and basis an escalation inherits from the attempt it replaces", async () => {
    const f = setup({ silent: true });
    const { line, ask, file } = await sendBook(f);
    await run(f, "emit_card", { title: "Guide received", body: "<p>I have the guide.</p>" });
    await finish(f);
    const keeper = f.tasks.get(f.tasks.capture.getAsk(ask.id)?.taskId ?? "");
    const keeperRef = keeper?.key || keeper?.id || "";
    await f.agent.converse("turn this guide into a web app");
    const first = await spawn(f, line, { shape: { basis: keeperRef } });
    const firstId = first.match(/Recorded task (\w{8})/)?.[1] ?? "";
    await briefOf(f, firstId);
    await finish(f);
    const attempt = f.tasks.get(firstId);
    const attemptRef = attempt?.key || attempt?.id || "";
    await f.agent.converse("that plan missed the point, try a stronger model");
    const before = f.tasks.list().length;

    // With no words of its own the retry inherits the attempt's, which name the book.
    writeFileSync(file?.path ?? "", "edited after it was sent\n");
    await expect(
      run(f, "spawn_crewmate", {
        title: "Plan the guide web app",
        goal: "Plan a web app built from the guide.",
        shape: { escalate_from: attemptRef },
      }),
    ).rejects.toThrow(
      `Nothing was spawned. Its words name an attached file its crewmate would start without: no message this call names, and no task its brief carries forward, holds an intact copy. No message keeps an intact copy of ${line}: ask the captain to send it again, or leave its line out if the work does not need it.`,
    );
    expect(f.tasks.list()).toHaveLength(before);

    // Naming no basis, the retry carries the attempt's, which keeps the book.
    writeFileSync(file?.path ?? "", book);
    const retried = await spawn(f, line, { shape: { escalate_from: attemptRef } });
    const retryId = retried.match(/Recorded task (\w{8})/)?.[1] ?? "";
    expect(retryId).not.toBe("");
    // Its first start waits for the go the ready-start wake asks the first mate for.
    await run(f, "update_task", { task: f.tasks.get(retryId)?.key, start_now: true });
    deliveredBook(f, retryId, await briefOf(f, retryId));
    await finish(f);
  });

  it("refuses a start from the very message whose kept copy changed, and asks for the file again", async () => {
    const f = setup({ silent: true });
    const { line, file } = await sendBook(f);
    writeFileSync(file?.path ?? "", "edited after it was sent\n");
    const before = f.tasks.list().length;

    await expect(spawn(f, line)).rejects.toThrow(
      `Nothing was spawned. Its words name an attached file its crewmate would start without: no message this call names, and no task its brief carries forward, holds an intact copy. No message keeps an intact copy of ${line}: ask the captain to send it again, or leave its line out if the work does not need it.`,
    );
    expect(f.tasks.list()).toHaveLength(before);
    await finish(f);
  });
});
