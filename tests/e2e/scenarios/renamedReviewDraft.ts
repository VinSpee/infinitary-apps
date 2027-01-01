import type { ScriptedArgs, ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { githubChange } from "./githubChange";

/** A real branch rename before the publication and review turn the crew normally runs. */
export function githubChangeAfterTaskBranchRename(branch: string): Scenario {
  return () => {
    const respond = githubChange();
    return (request) => {
      const answer = respond(request);
      if (!answer || !("calls" in answer)) return answer;
      let renamed = false;
      return {
        ...answer,
        calls: answer.calls.map((call): ScriptedCall => {
          if (call.name === "bash" && !renamed) {
            const args = call.args as ScriptedArgs<"bash">;
            if (args.command.startsWith("git commit ")) {
              renamed = true;
              return {
                ...call,
                args: { ...args, command: `git branch -m ${branch} && ${args.command}` },
              } as ScriptedCall;
            }
          }
          if (call.name === "open_change") {
            const args = call.args as ScriptedArgs<"open_change">;
            return { ...call, args: { ...args, branch } } as ScriptedCall;
          }
          return call;
        }),
      };
    };
  };
}
