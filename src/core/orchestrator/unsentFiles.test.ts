import { expect, it } from "vitest";
import { prepareComposerTurn } from "../composerTurn";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { unsentFilesRefusal } from "./unsentFiles";

// Intent: work whose words name an attached file starts only carrying it,
// and its refusal names the way that carries it. Once a message has ended,
// ask_id can no longer name it, so the task it is attached to is the way;
// a file no message keeps can only be sent again.
it("names the task keeping a file as the basis when its message cannot be named, and each file no message keeps", async () => {
  const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true });
  const keeper = seedTask(tasks, { id: "guide001", title: "Guide received", status: "completed" });
  const turn = prepareComposerTurn({
    text: "here is the guide",
    attachedFiles: [
      { name: "field-guide.epub", data: Buffer.from("PK\u0003\u0004guide").toString("base64") },
    ],
  });
  tasks.capture.openAsk({ id: "msg-guide-1", text: turn.text, messageFiles: turn.messageFiles });
  tasks.capture.attachAsk("msg-guide-1", keeper.id, "tool:emit_card");
  const kept = "[attached file: field-guide.epub, 9 B]";
  const lost = "[attached file: site-map.pdf, 2 KB]";
  const words = `turn this guide into a web app\n\n${kept}\n${lost}`;
  const check = (carried: string[]) =>
    unsentFilesRefusal(tasks, {
      words,
      files: [],
      carried,
      nameable: () => false,
      basisParam: "shape.basis",
    });

  expect(await check([])).toBe(
    `Its words name attached files its crewmate would start without: no message this call names, and no task its brief carries forward, holds an intact copy. ${keeper.key} keeps ${kept} with its message: name ${keeper.key} as shape.basis. No message keeps an intact copy of ${lost}: ask the captain to send it again, or leave its line out if the work does not need it.`,
  );
  expect(await check([keeper.key])).toBe(
    `Its words name an attached file its crewmate would start without: no message this call names, and no task its brief carries forward, holds an intact copy. No message keeps an intact copy of ${lost}: ask the captain to send it again, or leave its line out if the work does not need it.`,
  );
});

// Intent: the refusal offers only a way that carries the file. A steer
// attaches its message to the task before the task takes it, and a task's
// brief never carries the files of a message it refused, so that task named
// as the basis would be refused again with the same words.
it("offers a task as the basis only once its brief would carry the file", async () => {
  const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true });
  const steered = seedTask(tasks, { id: "steer001", title: "Build the reader", status: "running" });
  const turn = prepareComposerTurn({
    text: "use this guide",
    attachedFiles: [
      { name: "field-guide.epub", data: Buffer.from("PK\u0003\u0004guide").toString("base64") },
    ],
  });
  tasks.capture.openAsk({ id: "msg-guide-2", text: turn.text, messageFiles: turn.messageFiles });
  tasks.capture.attachAsk("msg-guide-2", steered.id, "tool:steer_crewmate", undefined, false, true);
  const kept = "[attached file: field-guide.epub, 9 B]";
  const check = (nameable: boolean, carried: string[] = []) =>
    unsentFilesRefusal(tasks, {
      words: `turn this guide into a web app\n\n${kept}`,
      files: [],
      carried,
      nameable: () => nameable,
      basisParam: "shape.basis",
    });
  const refused =
    "Its words name an attached file its crewmate would start without: no message this call names, and no task its brief carries forward, holds an intact copy.";
  const sendAgain = `${refused} The captain's message keeping ${kept} can no longer be named in ask_id, and no task was found whose brief would carry it: ask the captain to send it again, or leave its line out if the work does not need it.`;

  expect(await check(true)).toBe(
    `${refused} The captain's message msg-guide-2 keeps ${kept}: name it in ask_id.`,
  );
  expect(await check(false)).toBe(sendAgain);
  expect(await check(false, [steered.key])).toBe(sendAgain);

  tasks.capture.acceptAsks(steered.id, ["msg-guide-2"]);
  expect(await check(false)).toBe(
    `${refused} ${steered.key} keeps ${kept} with its message: name ${steered.key} as shape.basis.`,
  );
  expect(await check(false, [steered.key])).toBeUndefined();
});
