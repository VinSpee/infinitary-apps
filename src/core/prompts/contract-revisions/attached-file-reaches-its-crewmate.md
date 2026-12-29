# Work whose words name an attached file starts only carrying it

Five planning starts in a row began from words naming a book the captain had sent in an earlier message.
None named that message in `ask_id` or the task it was attached to as its basis, so each crewmate's brief named the book and delivered no copy, and each planner stopped to ask for it.

`spawn_crewmate` and `create_task` now refuse, before anything is filed or started, a call whose intent's words name a kept or referenced file (`[attached file: name, size]` or `[attached file: name, size, stays on <computer>: <path>]`) that no message it names and no task its brief carries forward (`basis`, or `shape.basis` and `shape.escalate_from`) holds an intact copy of.
A kept copy counts only while its digest matches the one its message recorded.
A spawn with `shape.escalate_from` is checked on the words and basis it inherits from the attempt it replaces when it names none of its own.
The refusal names, for each such line, the message keeping it, to name in `ask_id`, and the task that message is attached to, to name as the basis when that task's brief would carry the file; or, when neither way carries an intact copy, says to ask the captain to send it again or leave the line out.

Home: the refusal (`unsentFilesRefusal` in `src/core/orchestrator/unsentFiles.ts`), run by a spawn once intake resolves it (`fileRefusal` in `src/core/orchestrator/intake.ts`).
No prompt or tool text changes, so the fixed context does not change.
