import { fileSizeWords } from "@shared/attachments";
import type { HandoverFile } from "@shared/work";
import { seatTool } from "../axi/appToolWords";
import { crewmateHandoverDir } from "../paths";
import { verifyHandoverFiles } from "../tasks/handoverFiles";
import type { ReportDeclaration } from "../tasks/taskTurns";
import type { CrewCore } from "./crewCore";
import type { TaskRuntime } from "./crewRuntime";
import type { ReportSorting } from "./reportSorting";

/**
 * A report's handed files in the words the first mate reads (INF-992):
 * kept names and sizes, never content, and the task its steer names.
 */
function handedFilesLine(
  task: { id: string; key: string },
  files: readonly HandoverFile[],
): string {
  const named = files.map((file) => `${file.file} (${fileSizeWords(file.size)})`).join(", ");
  return `Files handed on, kept for ${seatTool("steer_crewmate")} files_from ${task.key || task.id}: ${named}.`;
}

export class CrewTurnReports {
  constructor(
    private readonly core: CrewCore,
    private readonly sorting: ReportSorting,
    private readonly turn: {
      startAutonomousTurn(task: TaskRuntime): void;
      endAutonomousTurn(task: TaskRuntime): void;
      endQuietTurn(task: TaskRuntime, rows: number[]): void;
    },
  ) {}

  /**
   * A report can come with no turn running. From Claude's client it can reach
   * the host before the SDK exposes the message that reveals the turn the client
   * began by itself: that turn opens here, so the prior turn's buffers cannot
   * consume or later erase the report, and the client's `continuation_ended`
   * ends it. No other backend begins a turn by itself: there the report's
   * command outlived the turn that ran it, so no event would ever end the turn
   * opened here, the report would never count and the lane would wait behind it.
   * That turn is the report alone, and ends once the report is recorded or refused.
   */
  recordReportFromSession(
    task: TaskRuntime,
    text: string,
    summary?: string,
    declared?: ReportDeclaration,
  ): string | Promise<string> {
    if (task.turn.busy) return this.recordReportInTurn(task, text, summary, declared);
    this.turn.startAutonomousTurn(task);
    const endLate = () => {
      const { session } = task;
      if (session && session.resume()?.backend !== "claude" && !session.isStreaming())
        this.turn.endAutonomousTurn(task);
    };
    let receipt: string | Promise<string>;
    try {
      receipt = this.recordReportInTurn(task, text, summary, declared);
    } catch (refused) {
      endLate();
      throw refused;
    }
    if (typeof receipt !== "string") return receipt.finally(endLate);
    endLate();
    return receipt;
  }

  private recordReportInTurn(
    task: TaskRuntime,
    text: string,
    summary?: string,
    declared?: ReportDeclaration,
  ): string | Promise<string> {
    this.turn.endQuietTurn(task, [...task.turn.rows]);
    // Handed files are checked whole here before the report counts, and
    // named in it by kept name and size only, never content (INF-992).
    if (declared?.files && declared.files.length > 0) {
      const { files } = declared;
      const dir = crewmateHandoverDir(this.core.options.paths, task.id);
      return (
        verifyHandoverFiles(dir, files)
          // A rule's notes file among them replaces the rule's notes, or the report is refused.
          .then(() => this.core.ruleNotes()?.takeBack(task.id, dir, files))
          .then(() =>
            this.recordReportBody(
              task,
              `${text}\n\n${handedFilesLine(task, files)}`,
              summary,
              // The files stay declared so a validation record beside them
              // is still the turn's report, which names them (`declaresBesideValidation`).
              declared,
              text,
            ),
          )
      );
    }
    return this.recordReportBody(task, text, summary, declared);
  }

  /**
   * A report a command's effect records (`reportFromStory`). A command that
   * became a background job can finish between turns, where no model run
   * follows to end the turn the report opens: that turn ends here, for a
   * refused report too, so the job's own end reaches the crewmate.
   */
  async recordReportFromCommand(
    task: TaskRuntime,
    text: string,
    summary?: string,
    declared?: ReportDeclaration,
  ): Promise<string> {
    const betweenTurns = !task.turn.busy;
    try {
      return await this.recordReportFromSession(task, text, summary, declared);
    } finally {
      if (betweenTurns && task.session && !task.session.isStreaming())
        this.turn.endAutonomousTurn(task);
    }
  }

  /**
   * Marks the turn still to come for the end of a command that made a story
   * the report. A client's own background work ends with no row, so which job
   * a turn heard cannot be read afterwards: only a command that is the task's
   * one job, with no other job's end still to be told, marks it.
   */
  storyReportedByCommand(task: TaskRuntime): void {
    if (task.turn.busy) return;
    const { inbox, runningJobCount } = this.core.options;
    const running = (runningJobCount?.(task.id) ?? 0) + (task.clientJobs ?? 0);
    if (running === 1 && !inbox.allFor(task.id).some(({ facts }) => facts?.kind === "job-exit"))
      task.storyReported = true;
  }

  /**
   * Whether the turn heard nothing but that command's end. Any other row it
   * read may ask for an answer, so its closing words stay a report.
   */
  heardStoryReported(task: TaskRuntime, read: number[]): boolean {
    const due = task.storyReported === true;
    task.storyReported = undefined;
    return due && read.every((id) => this.core.options.inbox.get(id)?.facts?.kind === "job-exit");
  }

  /** A report whose handed files, if any, are already checked. */
  private recordReportBody(
    task: TaskRuntime,
    text: string,
    summary?: string,
    declared?: ReportDeclaration,
    responseText = text,
  ): string | Promise<string> {
    // The committed version is read once the report counts, so a refused
    // report reads nothing and a validation record's own reads come first.
    const counted = (receipt: string): string | Promise<string> =>
      this.core.reportIntake.noteCommittedVersion(task)?.then(() => receipt) ?? receipt;
    const receipt = this.recordReportCounted(task, text, summary, declared, responseText);
    const answered = typeof receipt === "string" ? counted(receipt) : receipt.then(counted);
    if (declared?.sandboxLacks === undefined) return answered;
    return Promise.resolve(answered).then(async (words) => {
      // Read once the report counts: one with a validation record is checked and kept only then.
      const missing = task.explicitDeclared?.sandboxLacks;
      return missing ? `${words} ${await this.core.sandbox.said(task.id, missing)}` : words;
    });
  }

  private recordReportCounted(
    task: TaskRuntime,
    text: string,
    summary: string | undefined,
    declared: ReportDeclaration | undefined,
    responseText: string,
  ): string | Promise<string> {
    if (declared?.validation)
      return this.core.reportIntake
        .recordValidationReport(task, text, summary, declared, responseText)
        .then((receipt) => {
          this.core.cards.closeOut({ kind: "crewmate", taskId: task.id }, "report");
          this.sorting.noteWorkRuns(task, task.explicitDeclared, false);
          this.sorting.relayNow(task);
          return receipt;
        });
    const receipt = this.core.reportIntake.recordExplicitReport(
      task,
      text,
      summary,
      declared,
      responseText,
    );
    // The report is the crewmate's close-out for its new cards: they reach
    // the stage now. A card the captain already had waits for the turn's
    // end, so it comes back once, with the crewmate's last word (INF-926).
    this.core.cards.closeOut({ kind: "crewmate", taskId: task.id }, "report");
    // Before the relay, whose wake the first mate may read beside the crew status.
    this.sorting.noteWorkRuns(task, task.explicitDeclared, false);
    this.sorting.relayNow(task);
    return receipt;
  }
}
