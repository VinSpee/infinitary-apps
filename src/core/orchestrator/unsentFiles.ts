import { type KeptMessageFile, keptFileLine, type MessageFile } from "../overflow";
import { sha256OfFile } from "../tasks/handoverFiles";
import type { TaskService } from "../tasks/taskService";
import type { SpawnIntent } from "./intentBrief";

/**
 * A kept or referenced file's line as `keptFileLine` writes it, whatever the
 * name: the size the app writes (`fileSizeWords`) closes it. A pasted text
 * file's own `[attached file: name]` is not one, since its full-text pointer
 * rides in the words beside its preview.
 */
const FILE_LINE = /\[attached file: [^\n]*?, \d+(?:\.\d)? (?:B|KB|MB|GB)(?:, stays on [^\n]*?)?\]/g;

function keptKind(file: MessageFile): file is KeptMessageFile {
  return file.kind === "file" || file.kind === "reference";
}

/**
 * Whether a brief would hand the file over. A referenced file stays on its
 * computer and its crewmate checks the copy it fetches, so only a kept copy
 * is read here, against the digest its message recorded.
 */
async function intact(file: KeptMessageFile): Promise<boolean> {
  if (file.kind === "reference") return true;
  return (await sha256OfFile(file.path).catch(() => undefined)) === file.sha256;
}

/**
 * The lines in `words` naming an attached file that no intact copy among
 * `sent` is, each once: what a crewmate briefed with these words would be
 * told of and start without.
 */
export async function unsentFileLines(
  words: string,
  sent: readonly MessageFile[],
): Promise<string[]> {
  let rest = words;
  for (const file of sent) {
    if (!keptKind(file)) continue;
    const line = keptFileLine(file);
    if (rest.includes(line) && (await intact(file))) rest = rest.replaceAll(line, "");
  }
  return [...new Set(rest.match(FILE_LINE) ?? [])];
}

/** Every word of an intent a crewmate's brief prints. */
export function intentWords(intent: SpawnIntent): string {
  return [
    intent.userWords,
    intent.goal,
    ...(intent.constraints ?? []).map((constraint) => constraint.text ?? ""),
    intent.deliveryNote ?? "",
  ].join("\n");
}

/** The newest captain's message keeping an intact copy of the file `line` names. */
async function keeperOf(tasks: TaskService, line: string) {
  for (const ask of tasks.capture.listAsks().toReversed()) {
    for (const file of ask.messageFiles ?? []) {
      if (keptKind(file) && keptFileLine(file) === line && (await intact(file))) return ask;
    }
  }
  return undefined;
}

/**
 * Work the first mate files or starts carries the files of the messages it
 * names and of the tasks its brief carries forward (`CrewBrief.briefPictures`):
 * the call's basis, the attempt it escalates from. Before anything exists,
 * this answers why a crewmate briefed with `words` would be told of an
 * attached file it never receives, and how the call carries the file, or
 * nothing when every named file arrives intact.
 */
export async function unsentFilesRefusal(
  tasks: TaskService,
  input: {
    words: string;
    /** The kept files of the messages or card choice the call acts on. */
    files: readonly MessageFile[];
    /** Task refs whose messages' files the brief carries forward. */
    carried: readonly (string | undefined)[];
    /** Whether the call's ask_id may name this message. */
    nameable: (askId: string) => boolean;
    /** The call's name for its basis. */
    basisParam: string;
  },
): Promise<string | undefined> {
  const sent = [
    ...input.files,
    ...input.carried.flatMap((ref) => {
      const task = ref?.trim() ? tasks.resolve(ref.trim()) : undefined;
      return task ? tasks.capture.messageFiles(task.id) : [];
    }),
  ];
  const unsent = await unsentFileLines(input.words, sent);
  if (unsent.length === 0) return undefined;
  const ways = await Promise.all(
    unsent.map(async (line) => {
      const ask = await keeperOf(tasks, line);
      const task = ask?.taskId ? tasks.get(ask.taskId) : undefined;
      // A brief carries only the files `messageFiles` reads for its basis,
      // which leaves out a message a refused steer attached: offered as the
      // basis, such a task would be refused again with the same words.
      const carries =
        task && (await unsentFileLines(line, tasks.capture.messageFiles(task.id))).length === 0;
      const ref = task && carries ? task.key || task.id : undefined;
      const message = ask && input.nameable(ask.id) ? ask.id : undefined;
      // i18n-exempt: a refusal served to the first mate, never shown to a person
      if (message && ref)
        return `The captain's message ${message} keeps ${line}: name it in ask_id, or ${ref}, the task it is attached to, as ${input.basisParam}.`;
      // i18n-exempt: a refusal served to the first mate, never shown to a person
      if (message) return `The captain's message ${message} keeps ${line}: name it in ask_id.`;
      // i18n-exempt: a refusal served to the first mate, never shown to a person
      if (ref) return `${ref} keeps ${line} with its message: name ${ref} as ${input.basisParam}.`;
      // i18n-exempt: a refusal served to the first mate, never shown to a person
      if (ask)
        return `The captain's message keeping ${line} can no longer be named in ask_id, and no task was found whose brief would carry it: ask the captain to send it again, or leave its line out if the work does not need it.`;
      // i18n-exempt: a refusal served to the first mate, never shown to a person
      return `No message keeps an intact copy of ${line}: ask the captain to send it again, or leave its line out if the work does not need it.`;
    }),
  );
  // i18n-exempt: a refusal served to the first mate, never shown to a person
  return `Its words name ${unsent.length === 1 ? "an attached file" : "attached files"} its crewmate would start without: no message this call names, and no task its brief carries forward, holds an intact copy. ${ways.join(" ")}`;
}
